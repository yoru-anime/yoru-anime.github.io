import unittest
import numpy as np
from analyze import spoken_ads, repeated_section, verify_duration, download_playlist
from unittest.mock import patch
from pathlib import Path
import tempfile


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
        ad, = spoken_ads(cues, [], 1600)
        self.assertEqual(ad['action'], 'mute')
        self.assertAlmostEqual(ad['startAt'], 8.39)
        self.assertAlmostEqual(ad['endAt'], 29.61)
        self.assertEqual(spoken_ads([{'startAt': 1, 'endAt': 4, 'text': 'Один икс — это неизвестное число.'}], [], 100), [])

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
            self.assertIn('URI="resource-00000.bin"', text)
            self.assertLess(text.index('resource-00001.bin'), text.index('resource-00002.bin'))
            self.assertIn(b'/media/second?age=confirmed', (Path(temporary) / 'resource-00002.bin').read_bytes())
        with tempfile.TemporaryDirectory() as temporary, patch('analyze.read_media', side_effect=lambda _, url, *args: playlist if url.endswith('/media/playlist') else (_ for _ in ()).throw(RuntimeError('missing segment'))):
            with self.assertRaises(RuntimeError):
                download_playlist(backend, {'480': '/media/playlist'}, Path(temporary))


if __name__ == '__main__':
    unittest.main()
