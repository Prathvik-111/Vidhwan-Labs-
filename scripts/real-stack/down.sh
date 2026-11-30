#!/bin/bash
pkill -f "real-stack/smtp_sink.py"; pkill -f "uvicorn app.main:app --host 127.0.0.1 --port 8000"; pkill -f "vite --mode coach --port 5175"; pkill -f "node src/index.js"; echo stopped
