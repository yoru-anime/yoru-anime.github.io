import unittest
import numpy as np
from analyze import spoken_ads, repeated_section, verify_duration, download_playlist, promotional_graphic, distinguish_insertions
from unittest.mock import patch
from pathlib import Path
import tempfile
import os
import shutil
import subprocess


class AnalysisTest(unittest.TestCase):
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
