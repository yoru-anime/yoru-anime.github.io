import unittest
import numpy as np
from analyze import spoken_ads, repeated_section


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


if __name__ == '__main__':
    unittest.main()
