import gzip
import hashlib
import io
import csv
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from ocr import prepare_models
from analyze import ocr_text, ocr_data


class OCRModelTest(unittest.TestCase):
    def test_plain_text_output_is_rejected_instead_of_losing_all_coordinates(self):
        with patch('analyze.ocr_data', return_value=Path('weights')), patch('analyze.run', return_value=b'1XBET BONUS\n'):
            with self.assertRaisesRegex(RuntimeError, 'TSV format'):
                ocr_text(Path('card.png'))

    @unittest.skipUnless(shutil.which('tesseract'), 'Tesseract CLI is not installed')
    def test_real_cli_returns_word_coordinates_with_only_verified_weights(self):
        from PIL import Image, ImageDraw, ImageFont
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            weights = root / 'weights'
            weights.mkdir()
            cached = ocr_data()
            for language in ('eng', 'rus'):
                shutil.copyfile(cached / f'{language}.traineddata', weights / f'{language}.traineddata')
            self.assertFalse((weights / 'configs').exists())
            image = root / 'card.png'
            picture = Image.new('RGB', (1000, 180), 'white')
            ImageDraw.Draw(picture).text((60, 50), '1XBET BONUS', font=ImageFont.load_default(size=60), fill='black')
            picture.save(image)
            with patch('analyze.ocr_data', return_value=weights):
                rows = list(csv.DictReader(io.StringIO(ocr_text(image)), delimiter='\t'))
            words = [row for row in rows if row['text'].strip() and float(row['conf']) >= 60]
            self.assertIn('BONUS', ' '.join(row['text'] for row in words))
            self.assertTrue(all(int(row['width']) > 0 and int(row['height']) > 0 for row in words))

    def test_verified_cache_works_without_network_and_replaces_corruption(self):
        data = b'verified OCR weights'
        expected = hashlib.sha256(data).hexdigest()
        with tempfile.TemporaryDirectory() as temporary, patch('ocr.MODELS', {'eng': expected}):
            target = Path(temporary) / 'eng.traineddata'
            target.write_bytes(data)
            with patch('ocr.urllib.request.urlopen', side_effect=AssertionError('cache must not use network')):
                self.assertEqual(prepare_models(temporary), Path(temporary))
            target.write_bytes(b'damaged cached weights')
            with patch('ocr.urllib.request.urlopen', return_value=io.BytesIO(gzip.compress(data))):
                prepare_models(temporary)
            self.assertEqual(target.read_bytes(), data)

    def test_wrong_model_never_replaces_the_verified_destination(self):
        expected = hashlib.sha256(b'verified OCR weights').hexdigest()
        with tempfile.TemporaryDirectory() as temporary, patch('ocr.MODELS', {'eng': expected}), patch('ocr.time.sleep'):
            target = Path(temporary) / 'eng.traineddata'
            def wrong(*args, **kwargs):
                return io.BytesIO(gzip.compress(b'a different model'))
            with patch('ocr.urllib.request.urlopen', side_effect=wrong) as requests:
                with self.assertRaisesRegex(RuntimeError, 'verified eng OCR model'):
                    prepare_models(temporary)
            self.assertEqual(requests.call_count, 3)
            self.assertFalse(target.exists())

    def test_compressed_weights_cannot_exceed_the_size_limit(self):
        with tempfile.TemporaryDirectory() as temporary, patch('ocr.MODELS', {'eng': '0' * 64}), patch('ocr.MAXIMUM_DOWNLOAD', 128), patch('ocr.time.sleep'):
            def oversized(*args, **kwargs):
                return io.BytesIO(gzip.compress(b'x' * 1024))
            with patch('ocr.urllib.request.urlopen', side_effect=oversized):
                with self.assertRaises(RuntimeError):
                    prepare_models(temporary)
            self.assertFalse((Path(temporary) / 'eng.traineddata').exists())
