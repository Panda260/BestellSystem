# Piper-Sprachausgabe für die Durchsagen des BestellSystems.
# HTTP: POST / mit JSON {"text": "...", "voice": "...", "length_scale": 1.0} → audio/wav
FROM python:3.12-slim

RUN pip install --no-cache-dir "piper-tts[http]==1.9.2"

# Deutsche Stimmen fest ins Image, damit der Server ohne Internet startet
WORKDIR /voices
RUN python -m piper.download_voices --download-dir /voices \
      de_DE-thorsten-medium de_DE-thorsten-high de_DE-kerstin-low de_DE-ramona-low \
 && ls -la /voices

EXPOSE 5000
CMD ["python", "-m", "piper.http_server", "--host", "0.0.0.0", "--port", "5000", \
     "--data-dir", "/voices", "-m", "de_DE-thorsten-medium"]
