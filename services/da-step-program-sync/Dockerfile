FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    iputils-ping \
    curl \
    tzdata \
    && rm -rf /var/lib/apt/lists/*

ENV TZ=Asia/Jakarta
RUN cp /usr/share/zoneinfo/Asia/Jakarta /etc/localtime && echo "Asia/Jakarta" > /etc/timezone

COPY da-step-program-sync/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY da-batch-worker/reader.py /app/reader.py
COPY da-step-program-sync/ /app/

CMD ["python", "sync_service.py"]
