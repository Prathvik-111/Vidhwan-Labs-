import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError

from app.core.config import Settings


def _production_settings(**overrides):
    values = {
        "_env_file": None,
        "env": "production",
        "cookie_secure": True,
        "database_url": "postgresql://app:password@db.example/vidhwan",
        "jwt_secret": "j" * 48,
        "pseudonym_key": "p" * 24,
        "data_encryption_key": Fernet.generate_key().decode(),
        "object_storage_backend": "s3",
        "s3_bucket": "private-files",
        "s3_access_key": "access-key",
        "s3_secret_key": "secret-key",
        "judge0_base_url": "https://judge0.internal",
        "mail_service_url": "http://mail-service:8025",
        "mail_service_secret": "m" * 40,
        "app_public_url": "https://app.example.com",
        "corporate_database_url": "postgresql://corp:password@corp-db.example/enquiries",
        "corporate_enquiry_notification_email": "admin@example.com",
        "clamav_host": "clamav.internal",
        "cors_origins": "https://app.example.com",
        "ai_provider": "openai_compat",
        "ai_base_url": "https://ai.example/v1",
        "ai_api_key": "provider-api-key",
        "ai_model_economy": "economy-model",
    }
    values.update(overrides)
    return Settings(**values)


def test_production_settings_accept_complete_secure_configuration():
    assert _production_settings().env == "production"


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"jwt_secret": "replace-with-48-random-chars-minimum-32-required"}, "placeholder"),
        ({"data_encryption_key": "not-a-fernet-key"}, "Fernet"),
        ({"cors_origins": "http://app.example.com"}, "HTTPS origins"),
        ({"cors_origins": "https://app.example.com/path"}, "HTTPS origins"),
        ({"ai_provider": "none"}, "AI_PROVIDER=openai_compat"),
        ({"ai_model_economy": ""}, "AI_MODEL_ECONOMY"),
        ({"mail_service_url": ""}, "MAIL_SERVICE_URL"),
        ({"mail_service_secret": "short"}, "MAIL_SERVICE_SECRET"),
        ({"mail_service_secret": "replace-with-" + "x" * 30}, "placeholder"),
        ({"app_public_url": "http://app.example.com"}, "APP_PUBLIC_URL"),
        ({"corporate_enquiry_notification_email": ""}, "CORPORATE_ENQUIRY_NOTIFICATION_EMAIL"),
        ({"corporate_enquiry_notification_email": "not-an-email"}, "CORPORATE_ENQUIRY_NOTIFICATION_EMAIL"),
    ],
)
def test_production_settings_reject_unsafe_or_incomplete_configuration(overrides, message):
    with pytest.raises(ValidationError, match=message):
        _production_settings(**overrides)


def test_production_secrets_must_be_distinct():
    with pytest.raises(ValidationError, match="must be different"):
        _production_settings(pseudonym_key="j" * 48)
