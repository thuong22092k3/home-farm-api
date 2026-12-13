import hmac
import os
import re
import tempfile
import uuid
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

import boto3
from botocore.config import Config
from flask import Flask, jsonify, request, current_app

from count_fruit import MAX_BYTES, analyze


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


app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 2048


@app.post("/api/count")
def count_image():
    secret = os.environ.get("FRUIT_COUNT_INFERENCE_SECRET", "")
    authorization = request.headers.get("Authorization", "")
    if not secret or not hmac.compare_digest(
        authorization.encode(), f"Bearer {secret}".encode()
    ):
        return jsonify(error="Unauthorized"), 401

    payload = request.get_json(silent=True)
    image = payload.get("image") if isinstance(payload, dict) else None
    if not isinstance(image, str):
        return jsonify(error="Invalid media URL"), 400

    try:
        url = urlsplit(image)
        host = f'{os.environ["HOMEFARM_MEDIA_BUCKET"]}.s3.{os.environ["HOMEFARM_MEDIA_REGION"]}.amazonaws.com'
        if (url.scheme != "https" or url.netloc != host or url.query or url.fragment
                or not re.fullmatch(r"/public/media/[0-9a-f-]{36}\.(jpg|png|webp)", url.path)):
            return jsonify(error="Invalid media URL"), 400
    except ValueError:
        return jsonify(error="Invalid media URL"), 400
    except KeyError:
        current_app.logger.error("Fruit inference S3 configuration is missing")
        return jsonify(error="Fruit inference is unavailable"), 503

    try:
        with build_opener(NoRedirect()).open(image, timeout=8) as response:
            data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return jsonify(error="Image too large"), 413
        fruit_count, annotated_image = analyze(model_path(), data)
        key = f"public/media/{uuid.uuid4()}.jpg"
        result = {"fruitCount": fruit_count}
        try:
            boto3.client("s3", region_name=os.environ["HOMEFARM_MEDIA_REGION"],
                         config=Config(connect_timeout=5, read_timeout=15)).put_object(
                Bucket=os.environ["HOMEFARM_MEDIA_BUCKET"],
                Key=key,
                Body=annotated_image,
                ContentType="image/jpeg",
                CacheControl="public, max-age=31536000, immutable",
            )
            region = os.environ["HOMEFARM_MEDIA_REGION"]
            bucket = os.environ["HOMEFARM_MEDIA_BUCKET"]
            result["annotatedImageUrl"] = f"https://{bucket}.s3.{region}.amazonaws.com/{key}"
        except Exception as error:
            current_app.logger.error("YOLO counted %s fruit; annotated image upload failed (%s)",
                                     fruit_count, type(error).__name__)
            result["annotatedImageStatus"] = "UPLOAD_FAILED"
        return jsonify(result)
    except Exception as error:
        current_app.logger.error("Fruit inference failed (%s)", type(error).__name__)
        return jsonify(error="Fruit inference failed"), 502
