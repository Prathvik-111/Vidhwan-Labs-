from app.core import metrics


def test_request_metrics_expose_histogram_buckets_for_route_templates(monkeypatch):
    monkeypatch.setattr(metrics, "requests_total", {})
    monkeypatch.setattr(metrics, "requests_failed", {})
    monkeypatch.setattr(metrics, "request_duration_count", {})
    monkeypatch.setattr(metrics, "request_duration_sum", {})
    monkeypatch.setattr(metrics, "request_duration_buckets", {})

    metrics.observe_request("get", "/api/v1/items/{item_id}", 200, 0.02)
    metrics.observe_request("get", "/api/v1/items/{item_id}", 503, 0.6)
    exposition = metrics.render()

    assert "# TYPE vidhwan_http_request_duration_seconds histogram" in exposition
    assert 'vidhwan_http_request_duration_seconds_bucket{method="GET",path="/api/v1/items/{item_id}",le="0.025"} 1' in exposition
    assert 'vidhwan_http_request_duration_seconds_bucket{method="GET",path="/api/v1/items/{item_id}",le="1"} 2' in exposition
    assert 'vidhwan_http_request_duration_seconds_count{method="GET",path="/api/v1/items/{item_id}"} 2' in exposition
    assert 'vidhwan_http_request_errors_total{method="GET",path="/api/v1/items/{item_id}"} 1' in exposition
