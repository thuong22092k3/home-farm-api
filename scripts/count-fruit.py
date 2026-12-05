import runpy
from pathlib import Path

runpy.run_path(
    str(Path(__file__).resolve().parents[1] / "deploy/fruit-inference/count_fruit.py"),
    run_name="__main__",
)
