#!/bin/bash
# Lance les tests d'intégration (PostgreSQL 16 local sur le port 54329 requis, voir DOCUMENTATION).
cd "$(dirname "$0")/.." && source tests/env.sh && node tests/api.test.js
