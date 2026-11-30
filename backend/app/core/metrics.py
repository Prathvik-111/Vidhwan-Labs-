"""Minimal Prometheus text metrics without vendor SDK dependencies."""
from __future__ import annotations

import threading
import time


_lock = threading.Lock()
_DURATION_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0)
requests_total: dict[tuple[str, str], int] = {}
requests_failed: dict[tuple[str, str], int] = {}
request_duration_count: dict[tuple[str, str], int] = {}
request_duration_sum: dict[tuple[str, str], float] = {}
request_duration_buckets: dict[tuple[str, str], list[int]] = {}


def observe_request(method: str, path: str, status: int, elapsed: float) -> None:
    key = (method.upper(), path)
    with _lock:
        requests_total[key] = requests_total.get(key, 0) + 1
        request_duration_count[key] = request_duration_count.get(key, 0) + 1
        request_duration_sum[key] = request_duration_sum.get(key, 0.0) + elapsed
        bucket_counts = request_duration_buckets.setdefault(key, [0] * len(_DURATION_BUCKETS))
        for index, upper_bound in enumerate(_DURATION_BUCKETS):
            if elapsed <= upper_bound:
                bucket_counts[index] += 1
        if status >= 500:
            requests_failed[key] = requests_failed.get(key, 0) + 1


def render() -> str:
    lines = [
        "# HELP vidhwan_http_requests_total HTTP requests.",
        "# TYPE vidhwan_http_requests_total counter",
    ]
    with _lock:
        for (method, path), count in sorted(requests_total.items()):
            lines.append(
                f'vidhwan_http_requests_total{{method="{method}",path="{path}"}} {count}'
            )
        lines.extend([
            "# HELP vidhwan_http_request_errors_total HTTP server errors.",
            "# TYPE vidhwan_http_request_errors_total counter",
        ])
        for (method, path), count in sorted(requests_failed.items()):
            lines.append(
                f'vidhwan_http_request_errors_total{{method="{method}",path="{path}"}} {count}'
            )
        lines.extend([
            "# HELP vidhwan_http_request_duration_seconds Total HTTP request duration.",
            "# TYPE vidhwan_http_request_duration_seconds histogram",
        ])
        for (method, path), count in sorted(request_duration_count.items()):
            labels = f'method="{method}",path="{path}"'
            bucket_counts = request_duration_buckets[(method, path)]
            for upper_bound, bucket_count in zip(_DURATION_BUCKETS, bucket_counts):
                lines.append(
                    f'vidhwan_http_request_duration_seconds_bucket{{{labels},le="{upper_bound:g}"}} {bucket_count}'
                )
            lines.append(
                f'vidhwan_http_request_duration_seconds_bucket{{{labels},le="+Inf"}} {count}'
            )
            lines.append(
                f'vidhwan_http_request_duration_seconds_sum{{{labels}}} '
                f'{request_duration_sum[(method, path)]:.6f}'
            )
            lines.append(
                f'vidhwan_http_request_duration_seconds_count{{{labels}}} {count}'
            )
    lines.append("vidhwan_process_up 1")
    return "\n".join(lines) + "\n"
