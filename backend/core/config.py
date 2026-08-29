from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    PROJECT_NAME: str = "BidForge API"
    DEBUG: bool = False

    # Supabase
    SUPABASE_URL: str = ""
    SUPABASE_KEY: str = ""
    SUPABASE_JWT_SECRET: str = ""

    # AI providers. Generation runs on Groq; embeddings run on Gemini, which is
    # the only one of the two that exposes an embeddings endpoint.
    AI_PROVIDER: str = "groq"
    GEMINI_API_KEY: str = ""
    GROQ_API_KEY: str = ""
    HF_API_KEY: str = ""

    # Comma-separated list. Defaults cover local Next.js dev ports.
    CORS_ORIGINS: str = "http://localhost:3000,http://localhost:3001,http://localhost:3005"

    # Optional services
    RESEND_API_KEY: str = ""
    STRIPE_SECRET_KEY: str = ""
    POSTHOG_API_KEY: str = ""
    POSTHOG_HOST: str = "https://app.posthog.com"
    SENTRY_DSN: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]


settings = Settings()
