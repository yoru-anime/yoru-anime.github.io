"""Background analysis on a GitHub Actions runner; no inference in the browser."""
import argparse
import csv
import http.client
import io
import json
import os
import re
import subprocess
import tempfile
import time
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from ocr import prepare_models

BRAND = re.compile(r"(?<!\w)(?:1|one|один|ван|уан)[\s‐‑–-]*(?:[xх]|икс|экс)[\s‐‑–-]*(?:bet|bed|bat|вет|бет|бэт|бэд)(?!\w)|(?<!\w)икс\s*бет(?!\w)", re.I)
SPOKEN_SHORT_BRAND = re.compile(r"(?<!\w)1[\s‐‑–-]*[xх][\s‐‑–-]*[bб](?!\w)", re.I)
COMMERCIAL = re.compile(r"промокод|бонус|букмекер|ставк|регистр|выигрыш|фрибет|депозит|коэффициент|переходи|ссылк|promo|bonus|betting|register", re.I)
PROMOTIONAL_COPY = re.compile(r"один клик|одно движение.+одно нажатие|одно прикосновение.+одна любовь|сложная работа.+люблю простые вещи", re.I)
CAMPAIGN_FRAGMENT = re.compile(r"(?:(?:одно (?:движение|нажати[ея]|прикосновение)|одна любовь|один клик)[\s,.!?…]*)+", re.I)
OCR_BRAND = re.compile(r"(?<!\w)[1il|][\s‐‑–-]*[xх][\s‐‑–-]*(?:bet|вет|бет)(?!\w)", re.I)
OCR_CARD_BRAND = re.compile(r"(?<!\w)1IA[BS]ET(?!\w)", re.I)
OCR_COPY = re.compile(r"(?<!\w)(?:промокод\w*|бонус\w*|букмекер\w*|фрибет\w*|депозит\w*|bonus\w*|promo\w*|betting)(?!\w)", re.I)


def campaign_copy(text):
    return bool(PROMOTIONAL_COPY.search(text) or CAMPAIGN_FRAGMENT.fullmatch(text.strip()))


def commercial_speech(text):
    return bool(COMMERCIAL.search(text) or BRAND.search(text) or campaign_copy(text))


def spoken_brand(text):
    return bool(BRAND.search(text) or SPOKEN_SHORT_BRAND.search(text) and len(COMMERCIAL.findall(text)) >= 2)


def run(arguments, timeout=1200):
    # Logs from ffmpeg contain expiring signed media links; keep them off CI logs.
    result = subprocess.run(arguments, capture_output=True, timeout=timeout)
    if result.returncode:
        detail = result.stderr.decode('utf-8', errors='replace')
        detail = re.sub(r'(?:https?://|/media/)[^\s\"\']+', '[signed media]', detail)
        detail = ' | '.join(detail.splitlines()[-5:])[-1500:]
        raise RuntimeError(f"{Path(arguments[0]).name} failed (exit {result.returncode}): {detail}")
    return result.stdout


@lru_cache(maxsize=1)
def ocr_data():
    return prepare_models()


def ocr_text(image):
    # A private tessdata directory contains verified weights, not the distro's
    # configs/tsv file. Set the renderer directly instead of silently getting TXT.
    text = run(['tesseract', str(image), 'stdout', '--tessdata-dir', str(ocr_data()),
        '-l', 'eng+rus', '--oem', '1', '--psm', '11', '-c', 'tessedit_create_tsv=1'], timeout=30).decode('utf-8')
    if not {'level', 'left', 'top', 'width', 'height', 'conf', 'text'} <= set(text.split('\n', 1)[0].rstrip('\r').split('\t')):
        raise RuntimeError('Tesseract did not return word coordinates in TSV format')
    return text


def api(backend, secret, action, body):
    request = urllib.request.Request(backend + '/internal/analysis/' + action,
        data=json.dumps(body).encode(), method='POST',
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=58) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if action == 'claim' or error.code not in (429, 500, 502, 503, 504) or attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError):
            # A lost claim response may already have leased a job. Leave it for
            # lease recovery instead of accidentally claiming another episode.
            if action == 'claim' or attempt == 2:
                raise
        print(f'Retrying temporary {action} failure ({attempt + 1}/2).', flush=True)
        time.sleep(attempt + 1)


def media_url(backend, sources):
    quality = min(sources, key=lambda value: abs(int(value) - 480))
    value = urllib.parse.urljoin(backend, sources[quality])
    parsed = urllib.parse.urlsplit(value)
    if f'{parsed.scheme}://{parsed.netloc}' != backend or not parsed.path.startswith('/media/'):
        raise ValueError('Only the validated YORU media relay is accepted')
    return value


def read_media(backend, value, limit=64 * 1024 * 1024):
    """Fetch a complete relay resource; a missing HLS segment must fail the job."""
    url = media_url(backend, {'480': value})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=58) as response:
                if response.geturl() != url:
                    raise ValueError('Media relay redirected outside its signed resource')
                expected = response.headers.get('Content-Length')
                if expected and int(expected) > limit:
                    raise ValueError('Media resource is too large')
                data = response.read(limit + 1)
                if len(data) > limit or not data or expected and len(data) != int(expected):
                    raise RuntimeError('Incomplete media resource')
                return data
        except urllib.error.HTTPError as error:
            if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 3:
                raise RuntimeError(f'Media relay HTTP {error.code}') from None
        except (OSError, RuntimeError, http.client.HTTPException):
            if attempt == 3:
                raise RuntimeError('Could not download a complete media resource') from None
        time.sleep(attempt + 1)


def download_playlist(backend, sources, directory):
    url = media_url(backend, sources)
    text = read_media(backend, url, 2_000_000).decode('utf-8-sig')
    if not text.startswith('#EXTM3U') or '#EXT-X-ENDLIST' not in text:
        raise ValueError('A complete episode media playlist is required')
    durations = [float(value) for value in re.findall(r'^#EXTINF:([0-9.]+)', text, re.M)]
    duration = sum(durations)
    if not durations or len(durations) > 6000 or not 10 <= duration <= 14400 or any(value <= 0 or value > 60 for value in durations):
        raise ValueError('Invalid episode playlist duration')
    resources = {}
    fragmented = '#EXT-X-MAP:' in text
    def local(value, suffix='.ts'):
        remote = media_url(backend, {'480': urllib.parse.urljoin(url, value)})
        if remote not in resources:
            resources[remote] = f'resource-{len(resources):05d}{suffix}'
        return resources[remote]
    lines = []
    for line in text.splitlines():
        if line.startswith('#'):
            suffix = '.key' if line.startswith(('#EXT-X-KEY:', '#EXT-X-SESSION-KEY:')) else '.mp4'
            lines.append(re.sub(r'URI="([^"]+)"', lambda match: f'URI="{local(match[1], suffix)}"', line))
        else:
            lines.append(local(line.strip(), '.m4s' if fragmented else '.ts') if line.strip() else '')
    def download(item):
        remote, filename = item
        (directory / filename).write_bytes(read_media(backend, remote))
    # Bound fanout below the relay's per-client concurrency limit.
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(download, resources.items()))
    playlist = directory / 'episode.m3u8'
    playlist.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(f'Downloaded all {len(durations)} media segments ({duration:.1f} seconds).', flush=True)
    return playlist, duration


def verify_duration(expected, video_duration, audio_duration):
    if any(not abs(value - expected) <= 1 for value in (video_duration, audio_duration)):
        raise RuntimeError(f'Decoded media duration differs from the complete episode playlist ({expected:.3f}/{video_duration:.3f}/{audio_duration:.3f} seconds)')


def extract(backend, sources, directory, name):
    directory = directory / name
    directory.mkdir()
    playlist, expected_duration = download_playlist(backend, sources, directory)
    audio = directory / (name + '.wav')
    # Decode once at a low resolution; temporary media is removed with the job.
    video = directory / (name + '.mp4')
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        # Some source TS packets are marked corrupt even in browser playback.
        # All segments are already downloaded; duration checks below reject any
        # shortened decode without aborting on a recoverable demuxer warning.
        '-allowed_extensions', 'ALL', '-protocol_whitelist', 'file,crypto,data',
        '-i', str(playlist), '-t', '14400', '-map', '0:v:0', '-map', '0:a:0',
        '-vf', 'scale=384:-2', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28',
        '-fps_mode', 'passthrough', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '48k', str(video)], timeout=1800)
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', str(video),
        '-vn', '-ar', '16000', '-ac', '1', str(audio)])
    from scipy.io import wavfile
    rate, samples = wavfile.read(audio, mmap=True)
    probe = json.loads(run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(video)]))
    verify_duration(expected_duration, float(probe['format']['duration']), len(samples) / rate)
    return video, audio


def fingerprints(video, audio):
    import numpy as np
    from scipy.io import wavfile
    from scipy.signal import stft
    rate, samples = wavfile.read(audio)
    duration = len(samples) / rate
    _, times, spectrum = stft(samples.astype('float32') / 32768, fs=rate, nperseg=1024, noverlap=512)
    power = np.abs(spectrum)
    edges = np.unique(np.geomspace(2, len(power) - 1, 40).astype(int))
    features = np.array([np.log1p(100 * power[left:right].mean(axis=0)) for left, right in zip(edges[:-1], edges[1:])])
    step = .25
    audio_print = np.array([features[:, (times >= second) & (times < second + step)].mean(axis=1) for second in np.arange(0, duration - step, step)], dtype=np.float32)
    audio_print -= audio_print.mean(axis=1, keepdims=True)
    audio_print /= np.maximum(np.linalg.norm(audio_print, axis=1, keepdims=True), 1e-8)
    raw = run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', str(video),
        '-vf', 'fps=4,scale=17:8,format=gray', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 8, 17)
    hashes = (frames[:, :, 1:] > frames[:, :, :-1]).reshape(-1, 128)
    return duration, audio_print, hashes, step


def repeated_section(first, second, ending=False):
    """Accept long, continuous repetition in BOTH audio and frames of this studio."""
    import numpy as np
    duration, audio, images = first[:3]
    other_duration, other_audio, other_images = second[:3]
    step = first[3] if len(first) > 3 else 1
    if step != (second[3] if len(second) > 3 else 1):
        raise ValueError('Fingerprint sample rates differ')
    size = min(len(audio), len(images))
    other_size = min(len(other_audio), len(other_images))
    minimum = int(40 / step)
    start = max(0, size - int(420 / step)) if ending else 0
    finish = size if ending else min(size, int(720 / step))
    other_start = max(0, other_size - int(420 / step)) if ending else 0
    other_finish = other_size if ending else min(other_size, int(720 / step))
    left = audio[start:finish]
    right = other_audio[other_start:other_finish]
    similarity = left @ right.T
    candidates = []
    for offset in range(-len(left) + minimum, len(right) - minimum + 1):
        a = max(0, -offset)
        b = max(0, offset)
        length = min(len(left) - a, len(right) - b)
        sound = similarity[a + np.arange(length), b + np.arange(length)]
        picture = (images[start + a:start + a + length] == other_images[other_start + b:other_start + b + length]).mean(axis=1)
        # Encodes and credits can change individual frames and the voice mix.
        # Require continuous matching sound plus corroborating frames throughout
        # the candidate, instead of requiring every single hash bit to match.
        matches = sound > .9
        changes = np.diff(np.r_[True, matches, True].astype(int))
        for lo, hi in zip(np.where(changes == -1)[0], np.where(changes == 1)[0]):
            if lo > 0 and hi < length and (hi - lo) * step <= .5:
                matches[lo:hi] = True
        changes = np.diff(np.r_[False, matches, False].astype(int))
        for lo, hi in zip(np.where(changes == 1)[0], np.where(changes == -1)[0]):
            if 40 <= (hi - lo) * step <= (240 if ending else 200):
                if sound[lo:hi].mean() < .94 or (sound[lo:hi] > .9).mean() < .85 or picture[lo:hi].mean() < .8 or (picture[lo:hi] > .72).mean() < .75:
                    continue
                width = max(1, int(10 / step))
                if any(sound[index:min(index + width, hi)].mean() < .92 or picture[index:min(index + width, hi)].mean() < .70 for index in range(lo, hi, width)):
                    continue
                absolute = (start + a + lo) * step
                end = (start + a + hi) * step
                if ending and end < duration - 360:
                    continue
                if not ending and absolute > duration * .5:
                    continue
                candidates.append((hi - lo, float(sound[lo:hi].mean()), absolute, min(end, duration)))
    if not candidates:
        return None
    _, _, start_at, end_at = max(candidates)
    return {'startAt': float(start_at), 'endAt': float(end_at)}


def transcribe(audio, model, regions=None):
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps
    samples = decode_audio(str(audio))
    chunks = get_speech_timestamps(samples) if regions is None else []
    transcript, words = [], []
    # Keep each original 30-second window intact. Concatenating VAD chunks can
    # align one sentence across a long musical gap and discard real dialogue.
    windows = [(origin, min(len(samples), origin + 30 * 16000)) for origin in range(0, len(samples), 30 * 16000)] if regions is None else [
        (int(origin * 16000), min(len(samples), int((origin + 15) * 16000), int(end * 16000)))
        for start, end in regions for origin in range(int(start), int(end), 12)]
    for origin, finish in windows:
        if finish <= origin or regions is None and not any(chunk['start'] < finish and chunk['end'] > origin for chunk in chunks):
            continue
        segments, _ = model.transcribe(samples[origin:finish], language='ru', beam_size=5,
            word_timestamps=True, vad_filter=False, condition_on_previous_text=False,
            hallucination_silence_threshold=2, temperature=0)
        offset = origin / 16000
        for segment in segments:
            # Whisper already combines no-speech probability with log probability.
            # A confident sentence over music must not be discarded solely because
            # the window-level no-speech probability is high.
            if segment.avg_logprob < -1:
                continue
            text = segment.text.strip()
            if text and segment.end > segment.start:
                transcript.append({'startAt': offset + segment.start, 'endAt': offset + segment.end, 'text': text})
            for word in segment.words or []:
                if word.probability >= .55 and word.end > word.start:
                    words.append({'startAt': offset + word.start, 'endAt': offset + word.end, 'text': word.word})
    return transcript, words


def subtitle_cues(transcript, words):
    """Bound subtitles to recognized words and split at pauses or readable length."""
    cues = []
    for cue in transcript:
        timed = [word for word in words if cue['startAt'] - .05 <= word['startAt'] < word['endAt'] <= cue['endAt'] + .05]
        # A segment without credible word times must not linger over music.
        if not timed:
            if cue['endAt'] - cue['startAt'] <= 8:
                cues.append(cue)
            continue
        active = []
        def flush():
            if active:
                cues.append({'startAt': active[0]['startAt'], 'endAt': active[-1]['endAt'],
                    'text': re.sub(r'\s+([,.!?;:])', r'\1', ''.join(word['text'] for word in active)).strip()})
        for word in timed:
            if active and (word['startAt'] - active[-1]['endAt'] > 1.2 or word['endAt'] - active[0]['startAt'] > 7 or sum(len(item['text']) for item in active) + len(word['text']) > 100):
                flush()
                active = []
            if word['endAt'] - word['startAt'] > 3:
                flush()
                active = []
                continue
            active.append(word)
        flush()
    return cues


def spoken_ads(transcript, words, duration):
    ads = []
    for index, cue in enumerate(transcript):
        if not spoken_brand(cue['text']):
            continue
        start, end = cue['startAt'], cue['endAt']
        if not (COMMERCIAL.search(cue['text']) or campaign_copy(cue['text'])):
            # A name on its own is muted only over the spoken phrase.
            found = []
            nearby = [w for w in words if w['startAt'] >= start and w['endAt'] <= end + .1]
            for position in range(len(nearby)):
                for length in range(1, 6):
                    group = nearby[position:position + length]
                    if group and BRAND.search(' '.join(w['text'] for w in group)):
                        found.append((group[0]['startAt'], group[-1]['endAt']))
            if found:
                start, end = min(found, key=lambda value: value[1] - value[0])
        # Extend across adjacent commercial sentences, never through dialogue.
        for direction in (-1, 1):
            cursor = index + direction
            while 0 <= cursor < len(transcript):
                other = transcript[cursor]
                gap = start - other['endAt'] if direction < 0 else other['startAt'] - end
                maximum_gap = 6 if campaign_copy(other['text']) else 1.5
                if gap > maximum_gap or not commercial_speech(other['text']):
                    break
                start, end = min(start, other['startAt']), max(end, other['endAt'])
                if end - start > 100:
                    break
                cursor += direction
        start, end = max(0, start - .15), min(duration, end + .25)
        if end - start < 1.2:
            start, end = max(0, start - .5), min(duration, end + .5)
        if end - start > 175:
            continue
        if ads and start <= ads[-1]['endAt']:
            ads[-1]['endAt'] = max(ads[-1]['endAt'], end)
        else:
            ads.append({'startAt': start, 'endAt': end, 'action': 'mute', 'brand': '1xbet', 'confidence': .96, 'evidence': 'speech'})
    return ads


def merge_ads(ads):
    merged = []
    for ad in sorted(ads, key=lambda value: value['startAt']):
        if merged and ad['startAt'] <= merged[-1]['endAt'] and ad['endAt'] - merged[-1]['startAt'] <= 175:
            merged[-1]['endAt'] = max(merged[-1]['endAt'], ad['endAt'])
        else:
            merged.append(dict(ad))
    return merged


def advertising_text(text):
    rows = [row for row in csv.DictReader(io.StringIO(text), delimiter='\t') if row.get('text', '').strip()]
    joined = ' '.join(row['text'] for row in rows if float(row.get('conf', '-1')) >= 60)
    logo = ' '.join(row['text'] for row in rows if float(row.get('conf', '-1')) >= 40)
    # Compression can turn the logo's 1 into I or ruin the logo entirely.
    # Two clear advertising terms also justify rechecking the audio. Neither
    # route supplies playback actions: those still require recognized speech.
    return bool(COMMERCIAL.search(joined) and (BRAND.search(logo) or OCR_BRAND.search(logo)) or len(OCR_COPY.findall(joined)) >= 2)


def visual_ad_regions(video, duration, directory):
    """OCR can request more speech recognition, but cannot mute or skip on its own."""
    frames = directory / 'advertising-frames'
    frames.mkdir()
    step = 10
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', str(video),
        '-vf', f'fps=1/{step},scale=1152:-2', str(frames / '%05d.png')])
    regions = []
    for index, image in enumerate(sorted(frames.glob('*.png'))):
        text = ocr_text(image)
        if not advertising_text(text):
            continue
        # The fps filter samples around the center of each ten-second interval.
        start, end = max(0, index * step - step), min(duration, (index + 2) * step)
        if regions and start <= regions[-1][1]:
            regions[-1] = (regions[-1][0], end)
        else:
            regions.append((start, end))
    return regions


def promotional_graphic(image, text, offset=(0, 0)):
    """A large central logo and advertising copy; corner watermarks do not pass."""
    from PIL import Image
    import numpy as np
    with Image.open(image) as picture:
        width, height = picture.size
        pixels = np.asarray(picture.convert('RGB').resize((192, 108)), dtype=np.int16)
        edges = [(np.abs(np.diff(pixels, axis=axis)).max(axis=2) > 25).mean() for axis in (0, 1)]
        flat = sum(edges) / len(edges) < .08
    words = [row for row in csv.DictReader(io.StringIO(text), delimiter='\t') if row.get('text', '').strip() and float(row.get('conf', '-1')) >= 60]
    central = any((BRAND.search(row['text']) or OCR_BRAND.search(row['text']) or OCR_CARD_BRAND.search(row['text'])) and int(row['width']) > width * .25 and int(row['height']) > height * .06 and height * .15 < int(row['top']) + offset[1] < height * .8 for row in words)
    copy = COMMERCIAL.search(' '.join(row['text'] for row in words))
    return bool(central and flat and copy)


def ocr_frame(video, second, directory):
    image = directory / 'frame.png'
    run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', str(second),
        '-i', str(video), '-vf', 'scale=1152:-2', '-frames:v', '1', str(image)], timeout=30)
    text = ocr_text(image)
    if promotional_graphic(image, text):
        return True
    if not COMMERCIAL.search(text):
        return False
    # Sparse-page OCR can discard a large stylized logo as an illustration.
    # Retry its central region while retaining coordinates and flatness checks
    # relative to the original image, so a corner watermark still cannot pass.
    from PIL import Image
    cropped = directory / 'card.png'
    with Image.open(image) as picture:
        box = (int(picture.width * .2), int(picture.height * .15), int(picture.width * .8), int(picture.height * .6))
        picture.crop(box).save(cropped)
    text = ocr_text(cropped)
    return promotional_graphic(image, text, offset=box[:2])


def distinguish_insertions(video, ads, duration, directory, transcript=()):
    """Require promotional speech, a full-screen card and verified boundaries."""
    for ad in ads:
        start, end = ad['startAt'], ad['endAt']
        if end - start > 110:
            continue
        candidates = [second for value in range(int((min(duration, end + 6) - max(0, start - 6)) * 2) + 1) if (second := max(0, start - 6) + value * .5) < duration - .1]
        marks = [(second, ocr_frame(video, second, directory)) for second in candidates]
        groups, active = [], []
        for second, positive in marks:
            if positive:
                active.append(second)
            elif active:
                groups.append(active)
                active = []
        if active:
            groups.append(active)
        # A pre-roll can end with a short full-screen brand card. Accept the
        # video origin as its entry boundary only when ALL preceding speech is
        # explicit commercial copy, starting in the first four seconds. A story
        # sentence before an advert or a logo watermark cannot satisfy this.
        prefix = [cue for cue in transcript if cue['startAt'] < end]
        preroll = start <= 4 and 8 <= end <= 75 and len(prefix) >= 2 and all(commercial_speech(cue['text']) for cue in prefix)
        group = next((group for group in reversed(groups) if len(group) >= 2 and group[-1] - group[0] >= .5 and group[-1] >= end - 1 and (preroll or len(group) >= 3 and group[0] <= start + 1)), None)
        if not group:
            continue
        # OCR samples do not define exact insertion boundaries. Scene
        # cuts at both ends independently provide the actual seek interval.
        result = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'info', '-nostdin', '-ss', str(max(0, group[0] - 3)),
            '-i', str(video), '-t', str(group[-1] - group[0] + 7), '-vf', "select='gt(scene,0.5)',showinfo", '-an', '-f', 'null', '-'], capture_output=True, timeout=60)
        origin = max(0, group[0] - 3)
        if result.returncode:
            continue
        cuts = [origin + float(value) for value in re.findall(r'pts_time:([\d.]+)', result.stderr.decode('utf-8', errors='replace'))]
        before = [cut for cut in cuts if group[0] - 1.2 <= cut <= group[0] + .2 and cut <= start]
        after = [cut for cut in cuts if group[-1] - .2 <= cut <= group[-1] + 1.2 and cut >= end]
        if preroll and after:
            boundary = min(after)
            if not any(cue['startAt'] < boundary and not commercial_speech(cue['text']) for cue in transcript):
                # Require the card to disappear at the verified cut, rather than
                # choosing a cut somewhere inside the promotional animation.
                if not ocr_frame(video, min(duration - .1, boundary + .1), directory):
                    ad.update(startAt=0, endAt=boundary, action='skip', confidence=.99, evidence='fullscreen-ocr-and-speech')
                    continue
        if before and after and 2 < min(after) - max(before) <= 120:
            ad.update(startAt=max(before), endAt=min(after), action='skip', confidence=.99, evidence='fullscreen-ocr-and-speech')
    return ads


def process(job, backend, directory, model):
    print('Downloading validated episode media.', flush=True)
    video, audio = extract(backend, job['sources'], directory, 'episode')
    first = fingerprints(video, audio)
    duration = first[0]
    print(f'Transcribing {duration:.1f} seconds of audio.', flush=True)
    transcript, words = transcribe(audio, model)
    transcript = [dict(cue, endAt=min(cue['endAt'], duration)) for cue in transcript if cue['startAt'] < duration]
    opening, ending = None, None
    has_marker = lambda value: value and value.get('endAt', 0) > value.get('startAt', 0) + 2
    if job.get('neighbor') and (not has_marker(job.get('opening')) or not has_marker(job.get('ending'))):
        try:
            print('Comparing the neighboring episode from the same studio.', flush=True)
            other_video, other_audio = extract(backend, job['neighbor']['sources'], directory, 'neighbor')
            second = fingerprints(other_video, other_audio)
            opening = repeated_section(first, second)
            ending = repeated_section(first, second, ending=True)
        except (RuntimeError, subprocess.TimeoutExpired):
            print('Neighbor comparison unavailable; retaining only confirmed source markers.')
    print('Scanning advertising text independently of recognized speech.', flush=True)
    ads = spoken_ads(transcript, words, duration)
    regions = visual_ad_regions(video, duration, directory)
    if regions:
        print(f'Rechecking speech in {len(regions)} regions containing advertising text.', flush=True)
        extra_transcript, extra_words = transcribe(audio, model, regions=regions)
        ads.extend(spoken_ads(extra_transcript, extra_words, duration))
    print('Checking advertising speech and full-screen insertions.', flush=True)
    ads = distinguish_insertions(video, merge_ads(ads), duration, directory, transcript)
    for ad in ads:
        print(json.dumps({'advertising': ad}), flush=True)
        if ad['startAt'] < 4 and ad['action'] != 'skip':
            print(json.dumps({'unconfirmedPrerollSpeech': [cue for cue in transcript if cue['startAt'] < ad['endAt']]}), flush=True)
    return {'version': 8, 'duration': duration, 'opening': opening, 'ending': ending, 'ads': ads, 'transcript': subtitle_cues(transcript, words)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--jobs', type=int, default=1)
    parser.add_argument('--seed', default='')
    args = parser.parse_args()
    backend = os.environ.get('YORU_BACKEND', 'https://yoru-anime-api.vercel.app').rstrip('/')
    secret = os.environ['YORU_ANALYSIS_SECRET']
    if urllib.parse.urlsplit(backend).scheme != 'https':
        raise ValueError('HTTPS backend required')
    # Validate OCR weights before leasing work; distro defaults differ in accuracy.
    ocr_data()
    seed_key = ''
    if args.seed:
        alias, provider, number = args.seed.split(':')
        seeded = api(backend, secret, 'enqueue', {'alias': alias, 'provider': provider, 'episode': float(number)})
        seed_key = seeded.get('key', '')
        if seeded.get('status') == 'ready':
            print('The requested episode already has a saved analysis.', flush=True)
    else:
        # Preload a recent release even when nobody has requested playback yet.
        provider = ['anilibria', 'dreamcast', 'anidub'][datetime.now(timezone.utc).hour % 3]
        try:
            api(backend, secret, 'preload', {'provider': provider})
        except (urllib.error.URLError, TimeoutError):
            print(f'Preloading {provider} unavailable; continuing existing jobs.', flush=True)
    model = None
    failures = 0
    attempted, superseded = 0, 0
    while attempted < min(3, max(1, args.jobs)):
        response = api(backend, secret, 'claim', {'key': seed_key} if seed_key else {})
        seed_key = ''
        job = response.get('job')
        if not job:
            if response.get('superseded'):
                print('Obsolete analysis identity replaced by the current episode version.', flush=True)
                superseded += 1
                if superseded >= 12:
                    print('Obsolete queue cleanup limit reached; continuing on the next run.', flush=True)
                    break
                continue
            if response.get('retryable'):
                attempted += 1
                failures += 1
                print('Episode source unavailable during claim; queued for a later retry.', flush=True)
                continue
            print('No available analysis job.', flush=True)
            break
        attempted += 1
        print(f"Analyzing {job['alias']} / {job['provider']} / episode {job['number']}", flush=True)
        try:
            if model is None:
                from faster_whisper import WhisperModel
                model = WhisperModel(os.environ.get('YORU_WHISPER_MODEL', 'small'), device='cpu', compute_type='int8', cpu_threads=2, num_workers=1)
            with tempfile.TemporaryDirectory(prefix='yoru-analysis-') as temporary:
                result = process(job, backend, Path(temporary), model)
                api(backend, secret, 'complete', {'key': job['key'], 'lease': job['lease'], 'result': result})
                print(json.dumps({'complete': True, 'key': job['key'], 'duration': result['duration'], 'opening': result['opening'], 'ending': result['ending'], 'ads': len(result['ads']), 'subtitleCues': len(result['transcript'])}), flush=True)
        except Exception as error:
            failures += 1
            code = f' (HTTP {error.code})' if isinstance(error, urllib.error.HTTPError) else ''
            detail = f' ({error})' if isinstance(error, RuntimeError) else code
            print(f'Analysis failed: {type(error).__name__}{detail}; job returned for a bounded retry.', flush=True)
            api(backend, secret, 'fail', {'key': job['key'], 'lease': job['lease']})
    if failures:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
