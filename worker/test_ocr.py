import gzip
import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ocr import prepare_models


class OCRModelTest(unittest.TestCase):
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
