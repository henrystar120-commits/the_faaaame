#!/bin/bash
# Tests Chromium (Google Chrome + Playwright, PostgreSQL local port 54329).
cd "$(dirname "$0")/.." && source tests/env.sh && node tests/browser.test.js
