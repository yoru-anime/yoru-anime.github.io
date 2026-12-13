import unittest
import numpy as np
from analyze import spoken_ads, repeated_section, verify_duration, download_playlist, promotional_graphic, distinguish_insertions, subtitle_cues, transcribe, advertising_text, merge_ads, visual_ad_regions, main
from unittest.mock import patch
from pathlib import Path
import tempfile
import os
import shutil
import subprocess
import sys
from types import SimpleNamespace


class AnalysisTest(unittest.TestCase):
    def test_obsolete_queue_entries_do_not_consume_the_episode_budget(self):
        responses = iter([{'job': None, 'superseded': True}] * 3 + [
            {'job': {'key': 'current-key', 'lease': 'lease', 'alias': 'dreamcast-1', 'provider': 'dreamcast', 'number': 1}},
        ])
        actions = []
        def worker_api(backend, secret, action, body):
            actions.append(action)
            return next(responses) if action == 'claim' else {}
        result = {'duration': 1440, 'opening': None, 'ending': None, 'ads': [], 'transcript': []}
        with patch('sys.argv', ['analyze.py', '--jobs', '1']), patch.dict(os.environ, {'YORU_ANALYSIS_SECRET': 'secret'}), patch('analyze.ocr_data'), patch('analyze.api', side_effect=worker_api), patch('analyze.process', return_value=result) as process:
            with patch.dict(sys.modules, {'faster_whisper': SimpleNamespace(WhisperModel=lambda *args, **options: object())}):
                main()
        self.assertEqual(actions, ['preload', 'claim', 'claim', 'claim', 'claim', 'complete'])
        self.assertEqual(process.call_count, 1)

    def test_obsolete_queue_cleanup_has_a_bound_without_leasing_unlimited_work(self):
        def worker_api(backend, secret, action, body):
            return {'job': None, 'superseded': True} if action == 'claim' else {}
        with patch('sys.argv', ['analyze.py', '--jobs', '3']), patch.dict(os.environ, {'YORU_ANALYSIS_SECRET': 'secret'}), patch('analyze.ocr_data'), patch('analyze.api', side_effect=worker_api) as api, patch('analyze.process') as process:
            main()
        self.assertEqual(sum(call.args[2] == 'claim' for call in api.call_args_list), 12)
        process.assert_not_called()

    def test_commercial_speech_does_not_extend_into_story_dialogue(self):
        cues = [
            {'startAt': 1, 'endAt': 3, 'text': 'Они уже идут к воротам.'},
            {'startAt': 4, 'endAt': 6, 'text': 'Регистрируйся на один икс бет.'},
            {'startAt': 6.5, 'endAt': 9, 'text': 'Получай бонус по промокоду.'},
            {'startAt': 10, 'endAt': 14, 'text': 'Нам нужно спасти деревню.'},
        ]
        ads = spoken_ads(cues, [], 100)
        self.assertEqual(len(ads), 1)
        self.assertEqual(ads[0]['action'], 'mute')
        self.assertAlmostEqual(ads[0]['startAt'], 3.85)
        self.assertAlmostEqual(ads[0]['endAt'], 9.25)
        self.assertEqual(spoken_ads([cues[0], cues[-1]], [], 100), [])
        broken_brand, = spoken_ads([{'startAt': 110.14, 'endAt': 117.32,
            'text': 'Хочешь 400 долларов? Найди сайт 1XB, получай бонус за регистрацию и делай ставки на киберспорт.'}], [], 1600)
        self.assertEqual(broken_brand['action'], 'mute')
        self.assertAlmostEqual(broken_brand['startAt'], 109.99)
        self.assertEqual(spoken_ads([{'startAt': 1, 'endAt': 4, 'text': 'В кабинете 1XB нас ждут.'}], [], 100), [])

    def test_shifted_repeat_requires_picture_and_audio(self):
        rng = np.random.default_rng(42)
        def features():
            audio = rng.normal(size=(900, 32))
            audio /= np.linalg.norm(audio, axis=1, keepdims=True)
            pictures = rng.integers(0, 2, size=(900, 128)).astype(bool)
            return 900, audio, pictures
        first, second = features(), features()
        second[1][210:298] = first[1][50:138]
        second[2][210:298] = first[2][50:138]
        self.assertEqual(repeated_section(first, second), {'startAt': 50.0, 'endAt': 138.0})
        second[2][210:298] = rng.integers(0, 2, size=(88, 128)).astype(bool)
        self.assertIsNone(repeated_section(first, second))

    def test_recognized_xbed_campaign_stops_before_story(self):
        cues = [
            {'startAt': 8.54, 'endAt': 25.26, 'text': 'Одно движение, одно нажатие, одно прикосновение, одна любовь.'},
            {'startAt': 26.18, 'endAt': 29.36, 'text': 'Один клик, один XBED.'},
            {'startAt': 33.87, 'endAt': 37, 'text': 'Так вот, дальнобойная магия.'},
        ]
        words = [{'startAt': 27.7, 'endAt': 28, 'text': 'один'}, {'startAt': 28, 'endAt': 29.36, 'text': 'XBED'}]
        ad, = spoken_ads(cues, words, 1600)
        self.assertEqual(ad['action'], 'mute')
        self.assertAlmostEqual(ad['startAt'], 8.39)
        self.assertAlmostEqual(ad['endAt'], 29.61)
        self.assertEqual(spoken_ads([{'startAt': 1, 'endAt': 4, 'text': 'Один икс — это неизвестное число.'}], [], 100), [])
        for spelling in ['X-Bat', 'X‐Bet', 'X‑BED', 'Х-ВЕТ']:
            changed = [*cues[:1], dict(cues[1], text=f'Один клик, один {spelling}.'), *cues[2:]]
            with self.subTest(spelling=spelling):
                identified, = spoken_ads(changed, [], 1600)
                self.assertAlmostEqual(identified['startAt'], 8.39)
                self.assertAlmostEqual(identified['endAt'], 29.61)

    def test_full_campaign_includes_its_intro_but_not_unrelated_dialogue(self):
        cues = [
            {'startAt': 2.64, 'endAt': 6.5, 'text': 'У меня такая сложная работа, но я так люблю простые вещи.'},
            {'startAt': 8.54, 'endAt': 25.26, 'text': 'Одно движение, одно нажатие, одно прикосновение, одна любовь.'},
            {'startAt': 26.18, 'endAt': 29.36, 'text': 'Один клик, один XBED.'},
            {'startAt': 33.87, 'endAt': 37, 'text': 'Так вот, дальнобойная магия.'},
        ]
        ad, = spoken_ads(cues, [], 1600)
        self.assertAlmostEqual(ad['startAt'], 2.49)
        self.assertAlmostEqual(ad['endAt'], 29.61)
        def ocr(_, second, __):
            return 28.9 <= second <= 29.6
        cuts = subprocess.CompletedProcess([], 0, stderr=b'pts_time:4.155125')
        with tempfile.TemporaryDirectory() as directory, patch('analyze.ocr_frame', side_effect=ocr), patch('analyze.subprocess.run', return_value=cuts):
            completed, = distinguish_insertions(Path('video.mp4'), [dict(ad)], 1600, Path(directory), cues)
            self.assertEqual(completed['action'], 'skip')
            self.assertEqual(completed['startAt'], 0)
            self.assertAlmostEqual(completed['endAt'], 30.155125)
            story = [{'startAt': .2, 'endAt': 1.4, 'text': 'Нам пора идти к воротам.'}, *cues]
            conservative, = distinguish_insertions(Path('video.mp4'), [dict(ad)], 1600, Path(directory), story)
            self.assertEqual(conservative['action'], 'mute')
        with tempfile.TemporaryDirectory() as directory, patch('analyze.ocr_frame', side_effect=ocr), patch('analyze.subprocess.run', return_value=subprocess.CompletedProcess([], 0, stderr=b'')):
            conservative, = distinguish_insertions(Path('video.mp4'), [dict(ad)], 1600, Path(directory), cues)
            self.assertEqual(conservative['action'], 'mute')

    def test_split_campaign_with_deliberate_pauses_keeps_its_verified_preroll(self):
        cues = [
            {'startAt': 3.14, 'endAt': 6.5, 'text': 'У меня такая сложная работа, но я так люблю простые вещи.'},
            {'startAt': 7.8, 'endAt': 9.76, 'text': 'Одно движение.'},
            {'startAt': 9.76, 'endAt': 12.3, 'text': 'Одно нажатия.'},
            {'startAt': 16.6, 'endAt': 18.66, 'text': 'Одно прикосновение.'},
            {'startAt': 22.84, 'endAt': 24.86, 'text': 'Одна любовь.'},
            {'startAt': 25.85, 'endAt': 29.28, 'text': 'Один клик, один X-Bat.'},
            {'startAt': 121.16, 'endAt': 124.5, 'text': 'Дальнобойная магия — сложное умение.'},
        ]
        ad, = spoken_ads(cues, [], 1600)
        self.assertAlmostEqual(ad['startAt'], 2.99)
        self.assertAlmostEqual(ad['endAt'], 29.53)
        cuts = subprocess.CompletedProcess([], 0, stderr=b'pts_time:4.655125')
        with tempfile.TemporaryDirectory() as directory, patch('analyze.ocr_frame', side_effect=lambda _, second, __: 28.4 <= second <= 30.05), patch('analyze.subprocess.run', return_value=cuts):
            completed, = distinguish_insertions(Path('video.mp4'), [dict(ad)], 1600, Path(directory), cues)
            self.assertEqual(completed['action'], 'skip')
            self.assertEqual(completed['startAt'], 0)
            self.assertAlmostEqual(completed['endAt'], 30.155125)
        dialogue = dict(cues[3], text='Одно прикосновение к этому камню опасно.')
        limited, = spoken_ads([*cues[:3], dialogue, *cues[4:]], [], 1600)
        self.assertGreater(limited['startAt'], dialogue['endAt'])

    def test_visual_advertising_only_requests_speech_recognition(self):
        header = 'level\ttext\tconf\tleft\ttop\twidth\theight\n'
        brand = '5\t1XBET\t90\t920\t30\t180\t40\n'
        bonus = '5\tБОНУС\t90\t100\t600\t90\t40\n'
        self.assertTrue(advertising_text(header + brand + bonus))
        self.assertFalse(advertising_text(header + brand))
        self.assertFalse(advertising_text(header + bonus))
        self.assertTrue(advertising_text(header + '5\tIXBET\t47.9\t920\t30\t180\t40\n' + bonus))
        self.assertTrue(advertising_text(header + bonus + '5\tДЕПОЗИТ\t96\t304\t190\t69\t13\n'))
        self.assertFalse(advertising_text(header + '5\tIXBET\t47.9\t920\t30\t180\t40\n'))
        self.assertFalse(advertising_text(header + '5\tСТАВКА\t90\t20\t10\t90\t40\n5\tСЛЫШУ\t90\t120\t10\t90\t40\n'))
        self.assertEqual(spoken_ads([{'startAt': 10, 'endAt': 15, 'text': 'Нам пора идти к воротам.'}], [], 100), [])
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            def execute(args, **options):
                if args[0] == 'ffmpeg':
                    for index in range(1, 5):
                        (root / 'advertising-frames' / f'{index:05d}.png').touch()
                    return b''
                return (header + brand + (bonus if Path(args[1]).stem in ('00002', '00003') else '')).encode()
            with patch('analyze.run', side_effect=execute), patch('analyze.ocr_data', return_value=root):
                self.assertEqual(visual_ad_regions(Path('video.mp4'), 40, root), [(0, 40)])
        ads = spoken_ads([{'startAt': 12, 'endAt': 18, 'text': 'Бонус по промокоду в один икс бет.'}], [], 100)
        combined = merge_ads([dict(ads[0], startAt=15, endAt=20), *ads])
        self.assertEqual(len(combined), 1)
        self.assertEqual(combined[0]['action'], 'mute')
        self.assertAlmostEqual(combined[0]['startAt'], 11.85)
        self.assertEqual(combined[0]['endAt'], 20)

    def test_cyrillic_promotional_card_needs_a_large_logo_and_copy(self):
        from PIL import Image
        header = 'text\tconf\tleft\ttop\twidth\theight\n'
        logo = '1ХВЕТ\t90\t350\t200\t380\t90\n'
        copy = 'PROFESSIONALBETTING\t90\t350\t300\t380\t25\n'
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / 'card.png'
            Image.new('RGB', (1152, 648), '#00315a').save(image)
            self.assertTrue(promotional_graphic(image, header + logo + copy))
            self.assertFalse(promotional_graphic(image, header + logo))
            self.assertFalse(promotional_graphic(image, header + '1ХВЕТ\t90\t920\t30\t180\t40\n' + copy))
            crop = '1IABET\t79\t166\t107\t382\t87\nPROFESSIONALBETTING\t88\t168\t204\t338\t22\n'
            self.assertTrue(promotional_graphic(image, header + crop, offset=(230, 97)))
            self.assertFalse(promotional_graphic(image, header + '1IABET\t79\t166\t107\t382\t87\n', offset=(230, 97)))
            self.assertFalse(promotional_graphic(image, header + '1IABET\t79\t920\t30\t180\t40\n' + copy))
            noise = np.random.default_rng(29).integers(0, 256, (648, 1152, 3), dtype=np.uint8)
            Image.fromarray(noise).save(image)
            self.assertFalse(promotional_graphic(image, header + logo + copy))

    def test_quarter_second_repetition_retains_precise_offset(self):
        rng = np.random.default_rng(81)
        def features():
            audio = rng.normal(size=(800, 32))
            audio /= np.linalg.norm(audio, axis=1, keepdims=True)
            return 200, audio, rng.integers(0, 2, size=(800, 128)).astype(bool), .25
        first, second = features(), features()
        second[1][161:361] = first[1][122:322]
        second[2][161:361] = first[2][122:322]
        self.assertEqual(repeated_section(first, second), {'startAt': 30.5, 'endAt': 80.5})

    def test_codec_and_credit_differences_do_not_break_a_confirmed_opening(self):
        rng = np.random.default_rng(92)
        def features():
            sound = rng.normal(size=(1200, 35))
            sound /= np.linalg.norm(sound, axis=1, keepdims=True)
            return 300, sound, rng.integers(0, 2, size=(1200, 128)).astype(bool), .25
        first, second = features(), features()
        second[1][201:561] = first[1][121:481] + rng.normal(scale=.025, size=(360, 35))
        second[1][201:561] /= np.linalg.norm(second[1][201:561], axis=1, keepdims=True)
        second[2][201:561] = first[2][121:481]
        changed = rng.random((360, 128)) < .08
        second[2][201:561] ^= changed
        self.assertEqual(repeated_section(first, second), {'startAt': 30.25, 'endAt': 120.25})
        second[2][201:561] = rng.integers(0, 2, size=(360, 128)).astype(bool)
        self.assertIsNone(repeated_section(first, second))

    def test_shared_music_cannot_bridge_an_unrelated_visual_scene(self):
        rng = np.random.default_rng(93)
        audio = rng.normal(size=(480, 35))
        audio /= np.linalg.norm(audio, axis=1, keepdims=True)
        images = rng.integers(0, 2, size=(480, 128)).astype(bool)
        first = (120, audio.copy(), images.copy(), .25)
        second = (120, audio.copy(), images.copy(), .25)
        second[2][120:200] = rng.integers(0, 2, size=(80, 128)).astype(bool)
        self.assertIsNone(repeated_section(first, second))

    def test_subtitles_split_long_pauses_and_never_persist_through_music(self):
        transcript = [{'startAt': 33.87, 'endAt': 123.5, 'text': 'Так вот, дальнобойная магия.'}]
        words = [
            {'startAt': 33.87, 'endAt': 34.05, 'text': ' Так'},
            {'startAt': 34.05, 'endAt': 34.3, 'text': ' вот,'},
            {'startAt': 120.8, 'endAt': 122.1, 'text': ' дальнобойная'},
            {'startAt': 122.1, 'endAt': 123.5, 'text': ' магия.'},
        ]
        self.assertEqual(subtitle_cues(transcript, words), [
            {'startAt': 33.87, 'endAt': 34.3, 'text': 'Так вот,'},
            {'startAt': 120.8, 'endAt': 123.5, 'text': 'дальнобойная магия.'},
        ])
        self.assertEqual(subtitle_cues(transcript, []), [])
        stretched = [{'startAt': 33.87, 'endAt': 123.5, 'text': ' магия.'}]
        self.assertEqual(subtitle_cues(transcript, stretched), [])

    def test_transcription_preserves_original_time_across_long_musical_gaps(self):
        samples = np.zeros(125 * 16000, dtype=np.float32)
        chunks = [{'start': 3 * 16000, 'end': 5 * 16000}, {'start': 121 * 16000, 'end': 124 * 16000}]
        model = SimpleNamespace()
        def recognize(audio, **options):
            self.assertFalse(options['vad_filter'])
            word = SimpleNamespace(start=1, end=2.5, word=' Слова.', probability=.95)
            segment = SimpleNamespace(start=1, end=2.5, text='Слова.', no_speech_prob=.01, avg_logprob=-.1, words=[word])
            return iter([segment]), None
        model.transcribe = recognize
        modules = {
            'faster_whisper.audio': SimpleNamespace(decode_audio=lambda _: samples),
            'faster_whisper.vad': SimpleNamespace(get_speech_timestamps=lambda _: chunks),
        }
        with patch.dict(sys.modules, modules):
            transcript, words = transcribe(Path('audio.wav'), model)
        self.assertEqual([cue['startAt'] for cue in transcript], [1, 121])
        self.assertEqual([word['endAt'] for word in words], [2.5, 122.5])

    def test_confident_speech_over_music_and_visual_retry_keep_original_time(self):
        samples = np.zeros(90 * 16000, dtype=np.float32)
        word = SimpleNamespace(start=1, end=2.5, word=' Бонус.', probability=.95)
        segment = SimpleNamespace(start=1, end=2.5, text='Бонус.', no_speech_prob=.95, avg_logprob=-.1, words=[word])
        model = SimpleNamespace(transcribe=lambda audio, **options: (iter([segment]), None))
        modules = {
            'faster_whisper.audio': SimpleNamespace(decode_audio=lambda _: samples),
            'faster_whisper.vad': SimpleNamespace(get_speech_timestamps=lambda _: [{'start': 3 * 16000, 'end': 5 * 16000}]),
        }
        with patch.dict(sys.modules, modules):
            transcript, _ = transcribe(Path('audio.wav'), model)
            self.assertEqual(len(transcript), 1)
            recovered, _ = transcribe(Path('audio.wav'), model, regions=[(45, 65)])
            self.assertEqual([cue['startAt'] for cue in recovered], [46, 58])

    def test_missing_media_cannot_produce_shifted_analysis(self):
        verify_duration(1600.741, 1600.682, 1600.7)
        with self.assertRaises(RuntimeError):
            verify_duration(1600.741, 1579.8625, 1579.8625)

    def test_encrypted_playlist_requires_every_segment_and_keeps_order(self):
        backend = 'https://backend.example'
        playlist = b'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/media/key?age=confirmed"\n#EXTINF:10,\n/media/first?age=confirmed\n#EXTINF:10,\n/media/second?age=confirmed\n#EXT-X-ENDLIST\n'
        def read(_, url, *args):
            if url.endswith('/media/playlist'):
                return playlist
            return url.encode()
        with tempfile.TemporaryDirectory() as temporary, patch('analyze.read_media', side_effect=read):
            local, duration = download_playlist(backend, {'480': '/media/playlist'}, Path(temporary))
            text = local.read_text(encoding='utf-8')
            self.assertEqual(duration, 20)
            self.assertIn('URI="resource-00000.key"', text)
            self.assertLess(text.index('resource-00001.ts'), text.index('resource-00002.ts'))
            self.assertIn(b'/media/second?age=confirmed', (Path(temporary) / 'resource-00002.ts').read_bytes())
        with tempfile.TemporaryDirectory() as temporary, patch('analyze.read_media', side_effect=lambda _, url, *args: playlist if url.endswith('/media/playlist') else (_ for _ in ()).throw(RuntimeError('missing segment'))):
            with self.assertRaises(RuntimeError):
                download_playlist(backend, {'480': '/media/playlist'}, Path(temporary))

    @unittest.skipUnless(os.environ.get('YORU_TEST_FFMPEG') or shutil.which('ffmpeg'), 'ffmpeg is not installed')
    def test_downloaded_encrypted_hls_decodes_with_real_ffmpeg(self):
        ffmpeg = os.environ.get('YORU_TEST_FFMPEG') or shutil.which('ffmpeg')
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'source'
            target = Path(temporary) / 'download'
            source.mkdir()
            target.mkdir()
            key = source / 'sample.key'
            key.write_bytes(bytes(range(16)))
            info = source / 'keyinfo.txt'
            info.write_text(f'sample.key\n{key.as_posix()}\n', encoding='utf-8')
            made = subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=96x54:r=8',
                '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '12', '-c:v', 'libx264', '-g', '32', '-c:a', 'aac',
                '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', '-hls_key_info_file', str(info), str(source / 'sample.m3u8')], capture_output=True)
            self.assertEqual(made.returncode, 0, made.stderr.decode(errors='replace'))
            playlist = (source / 'sample.m3u8').read_text().replace('sample.key', '/media/sample.key')
            for file in source.glob('*.ts'):
                playlist = playlist.replace(file.name, '/media/' + file.name)
            def read(_, url, *args):
                return playlist.encode() if url.endswith('/media/playlist') else (source / url.split('/')[-1]).read_bytes()
            with patch('analyze.read_media', side_effect=read):
                local, duration = download_playlist('https://backend.example', {'480': '/media/playlist'}, target)
            self.assertGreaterEqual(duration, 12)
            decoded = subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-xerror', '-allowed_extensions', 'ALL',
                '-protocol_whitelist', 'file,crypto,data', '-i', str(local), '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], capture_output=True)
            self.assertEqual(decoded.returncode, 0, decoded.stderr.decode(errors='replace'))


if __name__ == '__main__':
    unittest.main()
