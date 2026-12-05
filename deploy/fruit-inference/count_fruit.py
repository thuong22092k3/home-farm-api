from functools import lru_cache
"""Count visible on-tree fruit with the CITDET YOLO11m ONNX export."""
import io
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


def count(model_path, data):
    with Image.open(io.BytesIO(data)) as source:
        image = ImageOps.contain(ImageOps.exif_transpose(source).convert("RGB"), (SIZE, SIZE))
    canvas = Image.new("RGB", (SIZE, SIZE), (114, 114, 114))
    canvas.paste(image, ((SIZE - image.width) // 2, (SIZE - image.height) // 2))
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
    detected = 0
    while remaining.size:
        best, rest = remaining[0], remaining[1:]
        intersection = np.maximum(0, np.minimum(maxes[best], maxes[rest]) -
                                  np.maximum(mins[best], mins[rest])).prod(axis=1)
        overlap = intersection / np.maximum(areas[best] + areas[rest] - intersection, 1e-6)
        remaining = rest[overlap <= 0.45]
        detected += 1
    return detected


if __name__ == "__main__":
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Image too large")
    print(count(sys.argv[1], data))
