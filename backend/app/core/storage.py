"""Private object storage adapters. Production uses S3-compatible signed URLs."""
from __future__ import annotations

from pathlib import Path

from .config import get_settings


def local_storage_path(storage_key: str) -> Path:
    return Path(get_settings().upload_dir) / storage_key


def presign_upload(storage_key: str, content_type: str) -> dict:
    s = get_settings()
    if s.object_storage_backend == "s3":
        import boto3
        kwargs = {
            "aws_access_key_id": s.s3_access_key,
            "aws_secret_access_key": s.s3_secret_key,
            "region_name": s.s3_region,
        }
        if s.s3_endpoint_url:
            kwargs["endpoint_url"] = s.s3_endpoint_url
        client = boto3.client("s3", **kwargs)
        url = client.generate_presigned_url(
            "put_object",
            Params={"Bucket": s.s3_bucket, "Key": storage_key, "ContentType": content_type},
            ExpiresIn=s.s3_signed_url_ttl_seconds,
        )
        return {"url": url, "method": "PUT", "expiresIn": s.s3_signed_url_ttl_seconds}
    local_storage_path(storage_key).parent.mkdir(parents=True, exist_ok=True)
    return {"url": f"/api/v1/private/uploads/{storage_key}", "method": "PUT",
            "expiresIn": s.s3_signed_url_ttl_seconds}


def presign_download(storage_key: str, filename: str) -> dict:
    s = get_settings()
    if s.object_storage_backend == "s3":
        import boto3
        kwargs = {
            "aws_access_key_id": s.s3_access_key,
            "aws_secret_access_key": s.s3_secret_key,
            "region_name": s.s3_region,
        }
        if s.s3_endpoint_url:
            kwargs["endpoint_url"] = s.s3_endpoint_url
        client = boto3.client("s3", **kwargs)
        url = client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": s.s3_bucket,
                "Key": storage_key,
                "ResponseContentDisposition": f'attachment; filename="{filename}"',
            },
            ExpiresIn=s.s3_signed_url_ttl_seconds,
        )
        return {"url": url, "expiresIn": s.s3_signed_url_ttl_seconds}
    return {"url": f"/api/v1/files/private/{storage_key}", "expiresIn": s.s3_signed_url_ttl_seconds}


def delete_object(storage_key: str) -> None:
    s = get_settings()
    if s.object_storage_backend == "s3":
        import boto3
        kwargs = {
            "aws_access_key_id": s.s3_access_key,
            "aws_secret_access_key": s.s3_secret_key,
            "region_name": s.s3_region,
        }
        if s.s3_endpoint_url:
            kwargs["endpoint_url"] = s.s3_endpoint_url
        boto3.client("s3", **kwargs).delete_object(Bucket=s.s3_bucket, Key=storage_key)
        return
    path = local_storage_path(storage_key)
    if path.exists():
        path.unlink()


def read_object(storage_key: str) -> bytes:
    s = get_settings()
    if s.object_storage_backend == "s3":
        import boto3
        kwargs = {
            "aws_access_key_id": s.s3_access_key,
            "aws_secret_access_key": s.s3_secret_key,
            "region_name": s.s3_region,
        }
        if s.s3_endpoint_url:
            kwargs["endpoint_url"] = s.s3_endpoint_url
        return boto3.client("s3", **kwargs).get_object(
            Bucket=s.s3_bucket, Key=storage_key)["Body"].read()
    return local_storage_path(storage_key).read_bytes()


def write_object(storage_key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
    """Server-side write (uploads that went through the API after scanning)."""
    s = get_settings()
    if s.object_storage_backend == "s3":
        import boto3
        kwargs = {
            "aws_access_key_id": s.s3_access_key,
            "aws_secret_access_key": s.s3_secret_key,
            "region_name": s.s3_region,
        }
        if s.s3_endpoint_url:
            kwargs["endpoint_url"] = s.s3_endpoint_url
        boto3.client("s3", **kwargs).put_object(Bucket=s.s3_bucket, Key=storage_key, Body=data, ContentType=content_type)
        return
    path = local_storage_path(storage_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
