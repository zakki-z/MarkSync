FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_PROJECT_ENVIRONMENT=/opt/venv

WORKDIR /app
COPY . .
RUN python -m pip install --no-cache-dir uv==0.12.23 \
    && uv sync --locked --no-dev \
    && useradd --system --uid 10001 --no-create-home app

USER app
EXPOSE 8000
CMD ["/opt/venv/bin/python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
