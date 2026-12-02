"""Settings come from environment variables only (see .env.example). Fail fast on weak secrets."""
from functools import lru_cache
import re
from typing import Literal
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: str = "development"
    database_url: str
    db_pool_min: int = 2
    db_pool_max: int = 10
    db_statement_cache_size: int = 100  # set 0 behind pgbouncer / Supabase transaction pooler

    jwt_secret: str = Field(min_length=32)
    pseudonym_key: str = Field(min_length=16)
    data_encryption_key: str
    access_ttl_minutes: int = 15
    refresh_ttl_days: int = 14
    cookie_secure: bool = True
    cors_origins: str = ""
    supported_locales: str = "en,hi,kn"
    rl_signup_per_hour: int = 10
    rl_login_ip_per_5min: int = 30
    rl_login_acct_per_15min: int = 8

    ai_provider: Literal["none", "openai_compat"] = "none"
    ai_base_url: str = ""
    ai_api_key: str = ""
    ai_model_economy: str = ""
    ai_model_strong: str = ""
    ai_reasoning_effort: Literal["", "low", "medium", "high"] = ""
    ai_cost_per_1k_input: float = 0.0001
    ai_cost_per_1k_output: float = 0.0004
    # Strong-model prices; unset = same as economy. Budgets are only right if these match the provider's price list.
    ai_cost_per_1k_input_strong: float | None = None
    ai_cost_per_1k_output_strong: float | None = None
    # Packs enabled in every new personal (self-signup) workspace; organisations enable theirs explicitly.
    personal_workspace_packs: str = "placement,adult_english,school"   # comma-separated pack ids; empty = none
    ai_cache_ttl_seconds: int = Field(default=30 * 24 * 60 * 60, ge=60, le=365 * 24 * 60 * 60)

    judge0_base_url: str = ""
    # Built-in runner (learning/local_runner.py) for single-service demo deploys without Judge0; never in production.
    local_code_runner: bool = False
    judge0_api_key: str = ""
    judge0_language_ids: dict[str, int] = {"python": 71, "java": 62, "cpp": 54}
    judge0_parallel_tests: int = Field(default=4, ge=1, le=16)
    judge0_cpu_time_limit_seconds: float = Field(default=2.0, gt=0, le=10)
    judge0_memory_limit_kb: int = Field(default=128000, ge=8000, le=512000)
    # Transactional email goes through the internal Nodemailer service (mail-service/); SMTP credentials live there.
    mail_service_url: str = ""
    mail_service_secret: str = ""
    app_public_url: str = "http://localhost:5173"   # coach app origin used to build links in emails
    password_reset_ttl_minutes: int = Field(default=30, ge=5, le=24 * 60)
    email_verification_ttl_minutes: int = Field(default=24 * 60, ge=10, le=7 * 24 * 60)
    require_email_verification: bool = True
    login_otp_ttl_minutes: int = Field(default=10, ge=2, le=30)
    login_otp_max_attempts: int = Field(default=5, ge=1, le=10)
    login_alerts_enabled: bool = True
    rl_email_ip_per_hour: int = 20        # forgot / resend-verification / OTP requests, per IP
    rl_email_acct_per_hour: int = 5       # ...and per target address
    rl_otp_verify_ip_per_15min: int = 30
    upload_dir: str = "uploads"
    object_storage_backend: str = "local"  # local | s3
    s3_endpoint_url: str = ""
    s3_region: str = "ap-south-1"
    s3_bucket: str = ""
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_signed_url_ttl_seconds: int = Field(default=900, ge=60, le=3600)
    clamav_host: str = ""
    clamav_port: int = 3310
    virus_scan_endpoint: str = ""
    corporate_database_url: str = ""
    corporate_enquiry_notification_email: str = ""
    metrics_enabled: bool = True
    # Optional: serve the built website + learning app from this process (single-service deploys, e.g. Render free).
    static_dir: str = ""

    @model_validator(mode="after")
    def _prod_checks(self):
        if self.corporate_enquiry_notification_email and not re.fullmatch(
            r"[^@\s]+@[^@\s]+\.[^@\s]+", self.corporate_enquiry_notification_email
        ):
            raise ValueError("CORPORATE_ENQUIRY_NOTIFICATION_EMAIL must be a valid email address")
        if self.env == "production" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true in production")
        if self.env == "production" and self.local_code_runner:
            raise ValueError("LOCAL_CODE_RUNNER is for demo deploys only; use Judge0 in production")
        if self.env == "production":
            required = {
                "JWT_SECRET": self.jwt_secret,
                "PSEUDONYM_KEY": self.pseudonym_key,
                "DATA_ENCRYPTION_KEY": self.data_encryption_key,
                "DATABASE_URL": self.database_url,
            }
            missing = [name for name, value in required.items() if not value]
            if missing:
                raise ValueError("Missing production settings: " + ", ".join(missing))
            secrets = {
                "JWT_SECRET": self.jwt_secret,
                "PSEUDONYM_KEY": self.pseudonym_key,
                "DATA_ENCRYPTION_KEY": self.data_encryption_key,
                "AI_API_KEY": self.ai_api_key,
                "S3_ACCESS_KEY": self.s3_access_key,
                "S3_SECRET_KEY": self.s3_secret_key,
                "JUDGE0_API_KEY": self.judge0_api_key,
                "MAIL_SERVICE_SECRET": self.mail_service_secret,
            }
            placeholders = ("replace-with", "change-me", "your-secret")
            weak = [
                name for name, value in secrets.items()
                if value and value.strip().lower().startswith(placeholders)
            ]
            if weak:
                raise ValueError("Replace placeholder production secrets: " + ", ".join(weak))
            configured_secrets = [value for value in secrets.values() if value]
            if len(set(configured_secrets)) != len(configured_secrets):
                raise ValueError("JWT_SECRET, PSEUDONYM_KEY and DATA_ENCRYPTION_KEY must be different")
            try:
                for key in self.data_encryption_key.split(","):
                    Fernet(key.strip().encode())
            except (TypeError, ValueError) as exc:
                raise ValueError("DATA_ENCRYPTION_KEY must contain valid Fernet keys") from exc
            if self.object_storage_backend != "s3":
                raise ValueError("OBJECT_STORAGE_BACKEND=s3 is required in production")
            if not self.judge0_base_url:
                raise ValueError("JUDGE0_BASE_URL is required in production")
            if not self.mail_service_url or not self.mail_service_secret:
                raise ValueError("MAIL_SERVICE_URL and MAIL_SERVICE_SECRET are required in production")
            if len(self.mail_service_secret) < 32:
                raise ValueError("MAIL_SERVICE_SECRET must be at least 32 characters")
            if not self.app_public_url.startswith("https://"):
                raise ValueError("APP_PUBLIC_URL must be the HTTPS coach app origin in production")
            if not self.corporate_database_url:
                raise ValueError("CORPORATE_DATABASE_URL is required in production")
            if not self.corporate_enquiry_notification_email:
                raise ValueError("CORPORATE_ENQUIRY_NOTIFICATION_EMAIL is required in production")
            if not self.cors_list:
                raise ValueError("CORS_ORIGINS must contain the production frontend origin(s)")
            for origin in self.cors_list:
                parsed_origin = urlsplit(origin)
                if (
                    parsed_origin.scheme != "https"
                    or not parsed_origin.netloc
                    or "*" in parsed_origin.netloc
                    or parsed_origin.path
                    or parsed_origin.query
                    or parsed_origin.fragment
                ):
                    raise ValueError("CORS_ORIGINS must contain HTTPS origins without paths")
            if not self.clamav_host and not self.virus_scan_endpoint:
                raise ValueError("CLAMAV_HOST or VIRUS_SCAN_ENDPOINT is required in production")
            if self.object_storage_backend == "s3" and not all((self.s3_bucket, self.s3_access_key, self.s3_secret_key)):
                raise ValueError("S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY are required for S3 storage")
            if self.ai_provider != "openai_compat":
                raise ValueError("AI_PROVIDER=openai_compat is required in production")
            if not all((self.ai_base_url, self.ai_api_key, self.ai_model_economy)):
                raise ValueError("AI_BASE_URL, AI_API_KEY and AI_MODEL_ECONOMY are required in production")
            if not self.ai_base_url.startswith("https://"):
                raise ValueError("AI_BASE_URL must use HTTPS in production")
            if self.judge0_base_url and not self.judge0_base_url.startswith(("http://", "https://")):
                raise ValueError("JUDGE0_BASE_URL must be an HTTP(S) URL")
        return self

    @property
    def personal_pack_list(self) -> list[str]:
        return [x.strip() for x in self.personal_workspace_packs.split(",") if x.strip()]

    @property
    def locales(self) -> list[str]:
        return [x.strip() for x in self.supported_locales.split(",") if x.strip()]

    @property
    def cors_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
