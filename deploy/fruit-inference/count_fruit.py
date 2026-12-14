from functools import lru_cache
"""Count visible on-tree fruit with the CITDET YOLO11m ONNX export."""
import io
import base64
import json
import sys

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps

SIZE = 640
MAX_BYTES = 10 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 24_000_000


@lru_cache(maxsize=1)
def load_session(model_path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    return ort.InferenceSession(model_path, options, providers=["CPUExecutionProvider"])


def analyze(model_path, data):
    with Image.open(io.BytesIO(data)) as source:
        original = ImageOps.exif_transpose(source).convert("RGB")
    original.thumbnail((2048, 2048))
    image = ImageOps.contain(original, (SIZE, SIZE))
    scale = min(SIZE / original.width, SIZE / original.height)
    offset_x = (SIZE - image.width) // 2
    offset_y = (SIZE - image.height) // 2
    canvas = Image.new("RGB", (SIZE, SIZE), (114, 114, 114))
    canvas.paste(image, (offset_x, offset_y))
    tensor = np.asarray(canvas, dtype=np.float32).transpose(2, 0, 1)[None] / 255
    session = load_session(model_path)
    output = session.run(None, {session.get_inputs()[0].name: tensor})[0]
    if output.ndim != 3 or output.shape[:2] != (1, 6):
        raise ValueError("Expected CITDET YOLO detections with two class scores")
    predictions = output[0].T
    selected = predictions[(predictions[:, 4] >= 0.25) & (predictions[:, 4] >= predictions[:, 5])]
    centers = selected[:, :2]
    half_sizes = selected[:, 2:4] / 2
    mins, maxes = centers - half_sizes, centers + half_sizes
    areas = selected[:, 2] * selected[:, 3]
    remaining = np.argsort(-selected[:, 4])
    boxes = []
    while remaining.size:
        best, rest = remaining[0], remaining[1:]
        intersection = np.maximum(0, np.minimum(maxes[best], maxes[rest]) -
                                  np.maximum(mins[best], mins[rest])).prod(axis=1)
        overlap = intersection / np.maximum(areas[best] + areas[rest] - intersection, 1e-6)
        remaining = rest[overlap <= 0.45]
        boxes.append((mins[best], maxes[best]))

    from PIL import ImageDraw, ImageFont

    draw = ImageDraw.Draw(original)
    line_width = max(4, original.width // 350)
    font = ImageFont.load_default(size=max(12, original.width // 120))
    for index, (minimum, maximum) in enumerate(boxes, start=1):
        left = max(0, min(original.width - 1, round((minimum[0] - offset_x) / scale)))
        top = max(0, min(original.height - 1, round((minimum[1] - offset_y) / scale)))
        right = max(0, min(original.width - 1, round((maximum[0] - offset_x) / scale)))
        bottom = max(0, min(original.height - 1, round((maximum[1] - offset_y) / scale)))
        if right > left and bottom > top:
            draw.rectangle((left, top, right, bottom), outline=(0, 0, 0), width=line_width + 2)
            draw.rectangle((left, top, right, bottom), outline=(40, 255, 70), width=line_width)
            label = str(index)
            text_box = draw.textbbox((0, 0), label, font=font)
            label_width = text_box[2] - text_box[0] + 8
            label_height = text_box[3] - text_box[1] + 6
            label_top = top - label_height if top >= label_height else top
            draw.rectangle((left, label_top, left + label_width, label_top + label_height), fill=(0, 120, 35))
            draw.text((left + 4, label_top + 2), label, fill=(255, 255, 255), font=font)
    output = io.BytesIO()
    original.save(output, format="JPEG", quality=88, optimize=True)
    return len(boxes), output.getvalue()


def count(model_path, data):
    return analyze(model_path, data)[0]


if __name__ == "__main__":
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Image too large")
    fruit_count, annotated_image = analyze(sys.argv[1], data)
    print(json.dumps({
        "fruitCount": fruit_count,
        "annotatedImageBase64": base64.b64encode(annotated_image).decode("ascii"),
    }))
