from pathlib import Path

import yaml


MANIFEST_PATH = Path(__file__).resolve().parents[1] / "deploy" / "k8s" / "backend.yaml"
GATEWAY_PATH = Path(__file__).resolve().parents[1] / "deploy" / "k8s" / "gateway.yaml"


def test_kubernetes_api_manifest_is_replicable_and_restricted():
    with MANIFEST_PATH.open(encoding="utf-8") as manifest_file:
        resources = {resource["kind"]: resource for resource in yaml.safe_load_all(manifest_file)}

    deployment = resources["Deployment"]
    pod_spec = deployment["spec"]["template"]["spec"]
    container = pod_spec["containers"][0]
    pod_annotations = deployment["spec"]["template"]["metadata"]["annotations"]
    hpa = resources["HorizontalPodAutoscaler"]
    api_pool_max = int(resources["ConfigMap"]["data"]["DB_POOL_MAX"])
    secret_env = {
        variable["name"]: variable["valueFrom"]["secretKeyRef"]
        for variable in container["env"]
        if "secretKeyRef" in variable.get("valueFrom", {})
    }

    assert deployment["spec"]["replicas"] == 2
    assert hpa["spec"]["maxReplicas"] == 5
    assert hpa["spec"]["maxReplicas"] * api_pool_max == 50
    assert deployment["spec"]["strategy"]["rollingUpdate"]["maxSurge"] == 0
    assert pod_spec["securityContext"]["runAsNonRoot"] is True
    assert container["securityContext"]["readOnlyRootFilesystem"] is True
    assert container["securityContext"]["allowPrivilegeEscalation"] is False
    assert container["readinessProbe"]["httpGet"]["path"] == "/readyz"
    assert container["livenessProbe"]["httpGet"]["path"] == "/healthz"
    assert pod_annotations["prometheus.io/path"] == "/metrics"
    assert "DATABASE_URL" in secret_env
    assert "OWNER_DATABASE_URL" not in secret_env
    assert container["envFrom"][0]["configMapRef"]["name"] == "vidhwan-api-config"


def test_gateway_routes_only_api_paths_over_tls():
    with GATEWAY_PATH.open(encoding="utf-8") as manifest_file:
        gateway, route = yaml.safe_load_all(manifest_file)

    listener = gateway["spec"]["listeners"][0]
    matches = route["spec"]["rules"][0]["matches"]
    assert listener["protocol"] == "HTTPS"
    assert listener["tls"]["mode"] == "Terminate"
    assert [match["path"]["value"] for match in matches] == ["/api/v1"]
    assert "app.example.com" in route["spec"]["hostnames"]


MAIL_PATH = Path(__file__).resolve().parents[1] / "deploy" / "k8s" / "mail-service.yaml"


def test_mail_service_is_internal_only_and_shares_the_signing_secret():
    with MAIL_PATH.open(encoding="utf-8") as f:
        mail = {resource["kind"]: resource for resource in yaml.safe_load_all(f)}
    with MANIFEST_PATH.open(encoding="utf-8") as f:
        api = {resource["kind"]: resource for resource in yaml.safe_load_all(f)}

    assert mail["Service"]["spec"]["type"] == "ClusterIP"
    ingress = mail["NetworkPolicy"]["spec"]["ingress"]
    assert len(ingress) == 1
    assert ingress[0]["from"] == [{"podSelector": {"matchLabels": {"app.kubernetes.io/name": "vidhwan-api"}}}]
    container = mail["Deployment"]["spec"]["template"]["spec"]["containers"][0]
    assert container["securityContext"]["readOnlyRootFilesystem"] is True

    def secret_ref(c, name):
        return next(v["valueFrom"]["secretKeyRef"] for v in c["env"] if v["name"] == name)
    api_container = api["Deployment"]["spec"]["template"]["spec"]["containers"][0]
    assert secret_ref(container, "MAIL_SERVICE_SECRET") == secret_ref(api_container, "MAIL_SERVICE_SECRET")
    assert api["ConfigMap"]["data"]["MAIL_SERVICE_URL"] == "http://vidhwan-mail:8025"
    assert "SMTP_HOST" not in api["ConfigMap"]["data"]          # SMTP credentials live only in the mail service
