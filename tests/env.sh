# Environnement des tests : vraie base PostgreSQL 16 locale + faux S3 + sandbox paiement
export NODE_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/shim_modules"
export DATABASE_URL="postgres://postgres@localhost:54329/fame_test"
export DATABASE_SSL=false
export PAYMENT_PROVIDER=sandbox SANDBOX_DELAY_MS=300 PAYMENT_WEBHOOK_SECRET=test-secret
export S3_ENDPOINT=http://localhost:9111 S3_REGION=us-east-1 S3_BUCKET=fame S3_ACCESS_KEY_ID=AKIATEST S3_SECRET_ACCESS_KEY=secrettest S3_PATH_STYLE=true
