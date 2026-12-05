import hmac
import json
import os
import re
import tempfile
from functools import lru_cache
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

import boto3
from botocore.config import Config

from count_fruit import MAX_BYTES, count


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@lru_cache(maxsize=1)
def model_path():
    with tempfile.NamedTemporaryFile(suffix=".onnx", delete=False) as model:
        path = Path(model.name)
        try:
            s3 = boto3.client("s3", region_name=os.environ["HOMEFARM_MEDIA_REGION"],
                              config=Config(connect_timeout=5, read_timeout=15))
            s3.download_fileobj(os.environ["HOMEFARM_MEDIA_BUCKET"],
                                os.environ.get("FRUIT_COUNT_MODEL_KEY", "models/best.onnx"),
                                model)
        except Exception:
            path.unlink(missing_ok=True)
            raise
    return str(path)


class handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode())

    def do_POST(self):
        secret = os.environ.get("FRUIT_COUNT_INFERENCE_SECRET", "")
        authorization = self.headers.get("Authorization", "")
        if not secret or not hmac.compare_digest(authorization.encode(), f"Bearer {secret}".encode()):
            return self.send_json(401, {"error": "Unauthorized"})

        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048:
                raise ValueError()
            image = json.loads(self.rfile.read(length))["image"]
            url = urlsplit(image)
            host = f'{os.environ["HOMEFARM_MEDIA_BUCKET"]}.s3.{os.environ["HOMEFARM_MEDIA_REGION"]}.amazonaws.com'
            if (url.scheme != "https" or url.netloc != host or url.query or url.fragment
                    or not re.fullmatch(r"/public/media/[0-9a-f-]{36}\.(jpg|png|webp)", url.path)):
                raise ValueError()
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.send_json(400, {"error": "Invalid media URL"})

        try:
            with build_opener(NoRedirect()).open(image, timeout=8) as response:
                data = response.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                return self.send_json(413, {"error": "Image too large"})
            return self.send_json(200, {"fruitCount": count(model_path(), data)})
        except Exception as error:
            self.log_error("Fruit inference failed (%s)", type(error).__name__)
            return self.send_json(502, {"error": "Fruit inference failed"})
