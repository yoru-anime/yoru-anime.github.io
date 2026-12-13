"""Use the same checked OCR weights in local verification and Actions."""
import hashlib
import io
import os
from pathlib import Path
import time
import urllib.error
import urllib.request


MODELS = {
    'eng': '5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747',
    'rus': 'eb9be824435f6bb0f993925acb85fd842c8418d6db7613c818e749e619a1ad6d',
}
MODEL_URL = 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/{language}/4.0.0_best_int/{language}.traineddata.gz'
MAXIMUM_DOWNLOAD = 16 * 1024 * 1024


def prepare_models(directory=None):
    import gzip
    directory = Path(directory or os.environ.get('YORU_OCR_CACHE') or Path.home() / '.cache' / 'yoru-ocr' / 'best-int-v1')
    directory.mkdir(parents=True, exist_ok=True)
    for language, expected in MODELS.items():
        target = directory / f'{language}.traineddata'
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == expected:
            continue
        for attempt in range(3):
            try:
                with urllib.request.urlopen(MODEL_URL.format(language=language), timeout=45) as response:
                    downloaded = response.read(MAXIMUM_DOWNLOAD + 1)
                if len(downloaded) > MAXIMUM_DOWNLOAD:
                    raise ValueError('OCR model download exceeds its size limit')
                with gzip.GzipFile(fileobj=io.BytesIO(downloaded)) as compressed:
                    data = compressed.read(MAXIMUM_DOWNLOAD + 1)
                if len(data) > MAXIMUM_DOWNLOAD or hashlib.sha256(data).hexdigest() != expected:
                    raise ValueError('OCR model checksum does not match the verified version')
                temporary = target.with_suffix('.tmp')
                temporary.write_bytes(data)
                temporary.replace(target)
                break
            except (urllib.error.URLError, TimeoutError, OSError, EOFError, ValueError):
                if attempt == 2:
                    raise RuntimeError(f'Could not prepare the verified {language} OCR model') from None
                time.sleep(attempt + 1)
    return directory
