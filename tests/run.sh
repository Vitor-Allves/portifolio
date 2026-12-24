#!/usr/bin/env bash
# Runs every CRM test suite against a throwaway local Postgres database and a
# fake Meta API. Nothing here touches a real database or sends a real
# WhatsApp message. See tests/README.md.
#
#   tests/run.sh                 # all suites (expects a finished `npm run build`)
#   tests/run.sh campaigns-api   # one suite
#   CRM_TEST_SERVER=dev tests/run.sh   # use `next dev` instead of `next start`
set -euo pipefail
cd "$(dirname "$0")/.."

: "${TEST_DATABASE_URL:=postgresql://postgres@localhost:5432/crm_test}"
PORT="${CRM_TEST_PORT:-3100}"
MODE="${CRM_TEST_SERVER:-start}"
export FAKE_GRAPH_DIR="${FAKE_GRAPH_DIR:-$(mktemp -d)}"
export FAKE_GRAPH_PORT="${FAKE_GRAPH_PORT:-3199}"
export CRM_TEST_BASE="http://localhost:${PORT}"
export DATABASE_URL="$TEST_DATABASE_URL"
# Test-only: signs sessions and encrypts the fixture Administrador's 2FA secret (seeds need it too).
export ANALYTICS_SESSION_SECRET="test-only-session-secret-0123456789abcdef"
LOGS="${CRM_TEST_LOGS:-$FAKE_GRAPH_DIR}"
mkdir -p "$LOGS"

case "$TEST_DATABASE_URL" in
  *localhost* | *127.0.0.1*) ;;
  *) echo "TEST_DATABASE_URL must point at a local database" >&2; exit 1 ;;
esac

SERVER_PID=""
GRAPH_PID=""
stop() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -n "$GRAPH_PID" ] && kill "$GRAPH_PID" 2>/dev/null || true
  SERVER_PID=""
  GRAPH_PID=""
  sleep 1
}
trap stop EXIT

# Empty database + fixtures ($@ = fixture names in tests/fixtures/seed-*.ts).
reset_db() {
  node tests/lib/reset-db.mjs
  for seed in "$@"; do npx tsx "tests/fixtures/seed-${seed}.ts"; done
}

# Fresh app server (the login rate limit lives in memory, so each suite gets its own).
start_server() {
  stop
  rm -f "$FAKE_GRAPH_DIR"/sent.jsonl "$FAKE_GRAPH_DIR"/uploads.jsonl "$FAKE_GRAPH_DIR"/reads.jsonl "$FAKE_GRAPH_DIR"/read-error "$FAKE_GRAPH_DIR"/voice-error "$FAKE_GRAPH_DIR"/upl-*.bin "$FAKE_GRAPH_DIR"/media-error "$FAKE_GRAPH_DIR"/ratelimit "$FAKE_GRAPH_DIR"/ai.jsonl "$FAKE_GRAPH_DIR"/ai-error "$FAKE_GRAPH_DIR"/gads.jsonl "$FAKE_GRAPH_DIR"/gads-error "$FAKE_GRAPH_DIR"/today-leads.json
  # Meta Ads answers are cached by URL across runs; start from the fake's current ones.
  rm -rf .next/cache/fetch-cache
  node tests/fixtures/fake-graph.mjs > "$LOGS/fake-graph.log" 2>&1 &
  GRAPH_PID=$!
  local cmd=(./node_modules/.bin/next start -p "$PORT")
  [ "$MODE" = "dev" ] && cmd=(./node_modules/.bin/next dev --webpack -p "$PORT")
  ANALYTICS_SESSION_SECRET="test-only-session-secret-0123456789abcdef" \
  WHATSAPP_APP_SECRET="local-app-secret" \
  WHATSAPP_WEBHOOK_VERIFY_TOKEN="local-verify" \
  WHATSAPP_ACCESS_TOKEN="fake-token" \
  WHATSAPP_PHONE_NUMBER_ID="000000" \
  WHATSAPP_BUSINESS_ACCOUNT_ID="waba-test" \
  WHATSAPP_GRAPH_BASE_URL="http://localhost:${FAKE_GRAPH_PORT}" \
  META_SYSTEM_USER_TOKEN="fake-meta-token" \
  META_BUSINESS_ID="biz-test" \
  META_GRAPH_BASE_URL="http://localhost:${FAKE_GRAPH_PORT}" \
  CRON_SECRET="${CRON_SECRET_FOR_TEST:-}" \
  ANTHROPIC_API_KEY="${AI_KEY_FOR_TEST:-}" \
  CRM_AI_BASE_URL="http://localhost:${FAKE_GRAPH_PORT}" \
  GOOGLE_ADS_CLIENT_ID="${GADS_FOR_TEST:+test-client.apps.googleusercontent.com}" \
  GOOGLE_ADS_CLIENT_SECRET="${GADS_FOR_TEST:+test-only-client-secret}" \
  GOOGLE_ADS_REFRESH_TOKEN="${GADS_FOR_TEST:+test-only-refresh-token}" \
  GOOGLE_ADS_LOGIN_CUSTOMER_ID="${GADS_FOR_TEST:+975-000-0000}" \
  GOOGLE_ADS_DEVELOPER_TOKEN="${GADS_FOR_TEST:+retired-developer-token}" \
  GOOGLE_ADS_BASE_URL="http://localhost:${FAKE_GRAPH_PORT}/gads" \
    "${cmd[@]}" > "$LOGS/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 120); do
    curl -s -o /dev/null "http://localhost:${PORT}/intelligence/login/" && return 0
    sleep 1
  done
  echo "server did not start; see $LOGS/server.log" >&2
  exit 1
}

run_suite() {
  local name="$1"
  echo
  echo "=== $name ==="
  case "$name" in
    schema) node tests/suites/schema.test.mjs ;;
    dashboard-data) reset_db base && npx tsx tests/suites/dashboard-data.test.ts ;;
    report-simplified) npx tsx tests/suites/report-simplified.test.ts ;;
    lead-results) npx tsx tests/suites/lead-results.test.ts ;;
    prospecting-unit) npx tsx tests/suites/prospecting.test.ts ;;
    audio-ogg-unit) npx tsx tests/suites/audio-ogg.test.ts ;;
    dashboard-e2e) reset_db base && start_server && node tests/suites/dashboard.e2e.mjs ;;
    campaigns-api) reset_db base campaigns && start_server && node tests/suites/campaigns.api.mjs ;;
    prospecting-api) reset_db base campaigns && start_server && node tests/suites/prospecting.api.mjs ;;
    prospecting-e2e) reset_db base campaigns && start_server && node tests/suites/prospecting.e2e.mjs ;;
    contact-images-api) reset_db base campaigns && start_server && node tests/suites/contact-images.api.mjs ;;
    campaigns-e2e) reset_db base campaigns && start_server && node tests/suites/campaigns.e2e.mjs ;;
    regression) reset_db base campaigns && start_server && node tests/suites/regression.e2e.mjs ;;
    catalog-api) reset_db base campaigns && start_server && node tests/suites/catalog.api.mjs ;;
    catalog-e2e) reset_db base campaigns && start_server && node tests/suites/catalog.e2e.mjs ;;
    fields-api) reset_db base campaigns && start_server && npx tsx tests/suites/fields.api.mjs ;;
    fields-e2e) reset_db base campaigns && start_server && node tests/suites/fields.e2e.mjs ;;
    team-api) reset_db base campaigns && start_server && npx tsx tests/suites/team.api.mjs ;;
    team-e2e) reset_db base campaigns && start_server && node tests/suites/team.e2e.mjs ;;
    access-api) reset_db base campaigns && start_server && node tests/suites/access.api.mjs ;;
    access-e2e) reset_db base campaigns && start_server && node tests/suites/access.e2e.mjs ;;
    tasks-api) reset_db base campaigns && start_server && node tests/suites/tasks.api.mjs ;;
    tasks-e2e) reset_db base campaigns && start_server && node tests/suites/tasks.e2e.mjs ;;
    # The daily check needs CRON_SECRET; only these suites start the server with one (test-only value).
    automations-api) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && node tests/suites/automations.api.mjs ;;
    automations-e2e) reset_db base campaigns && start_server && node tests/suites/automations.e2e.mjs ;;
    conversations-api) reset_db base campaigns && start_server && node tests/suites/conversations.api.mjs ;;
    atendimento-api) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && npx tsx tests/suites/atendimento.api.mjs ;;
    atendimento-e2e) reset_db base campaigns && start_server && node tests/suites/atendimento.e2e.mjs ;;
    # Base de prospecção (v38): imported for a campaign, a lead only when it answers.
    prospects-api) reset_db base campaigns && start_server && node tests/suites/prospects.api.mjs ;;
    prospects-e2e) reset_db base campaigns && start_server && node tests/suites/prospects.e2e.mjs ;;
    conversations-e2e) reset_db base campaigns && start_server && node tests/suites/conversations.e2e.mjs ;;
    whatsapp-web-api) reset_db base campaigns && start_server && node tests/suites/whatsapp-web.api.mjs ;;
    whatsapp-web-e2e) reset_db base campaigns && start_server && node tests/suites/whatsapp-web.e2e.mjs ;;
    campaign-audience-api) reset_db base campaigns && start_server && node tests/suites/campaign-audience.api.mjs ;;
    campaign-audience-e2e) reset_db base campaigns && start_server && node tests/suites/campaign-audience.e2e.mjs ;;
    # The campaigns' scheduler needs CRON_SECRET (test-only value).
    campaign-schedule-api) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && node tests/suites/campaign-schedule.api.mjs ;;
    # Teste A/B (v39): two models on a share of the audience, the winner to the rest.
    campaign-ab-api) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && npx tsx tests/suites/campaign-ab.api.mjs ;;
    campaign-ab-e2e) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && node tests/suites/campaign-ab.e2e.mjs ;;
    campaign-schedule-e2e) reset_db base campaigns && start_server && node tests/suites/campaign-schedule.e2e.mjs ;;
    clients-api) reset_db base campaigns && start_server && node tests/suites/clients.api.mjs ;;
    clients-e2e) reset_db base campaigns && start_server && node tests/suites/clients.e2e.mjs ;;
    client-followup-api) reset_db base campaigns && start_server && node tests/suites/client-followup.api.mjs ;;
    client-followup-e2e) reset_db base campaigns && start_server && node tests/suites/client-followup.e2e.mjs ;;
    dashboard-reports-api) reset_db base campaigns && start_server && node tests/suites/dashboard-reports.api.mjs ;;
    dashboard-reports-e2e) reset_db base campaigns && start_server && node tests/suites/dashboard-reports.e2e.mjs ;;
    goals-api) reset_db base campaigns && start_server && node tests/suites/goals.api.mjs ;;
    goals-e2e) reset_db base campaigns && start_server && node tests/suites/goals.e2e.mjs ;;
    media-api) reset_db base campaigns && start_server && node tests/suites/media.api.mjs ;;
    media-e2e) reset_db base campaigns && start_server && node tests/suites/media.e2e.mjs ;;
    intelligence-import) reset_db base campaigns && start_server && node tests/suites/intelligence-import.api.mjs ;;
    client-results) reset_db base campaigns && start_server && node tests/suites/client-results.mjs ;;
    client-leads) local GADS_FOR_TEST=1; local CRON_SECRET_FOR_TEST="test-only-cron-secret"; rm -f "$FAKE_GRAPH_DIR"/today-leads.json; reset_db base campaigns && start_server && node tests/suites/client-leads.mjs ;;
    # Automação 18 (v40): a contact's answer, in one line, on the WhatsApp of the notices.
    reply-notice-api) reset_db base campaigns && start_server && node tests/suites/reply-notice.api.mjs ;;
    # Respostas automáticas (v41): the phone's own answers count for nothing; today's sorted out.
    auto-reply-api) reset_db base campaigns && start_server && npx tsx tests/suites/auto-reply.api.mjs ;;
    success-api) reset_db base campaigns && start_server && node tests/suites/success.api.mjs ;;
    # Google Ads against the fake API in fake-graph.mjs (test-only credentials, plus a retired developer token that must never be sent).
    google-ads-api) local GADS_FOR_TEST=1; reset_db base campaigns && start_server && node tests/suites/google-ads.api.mjs ;;
    # The AI assistant: first without a key (not configured), then with a test-only key against the fake API.
    ai-api) reset_db base campaigns && start_server && node tests/suites/ai-off.api.mjs
      local AI_KEY_FOR_TEST="test-only-anthropic-key"; start_server && node tests/suites/ai.api.mjs ;;
    ai-e2e) local AI_KEY_FOR_TEST="test-only-anthropic-key"; reset_db base campaigns && start_server && node tests/suites/ai.e2e.mjs ;;
    funnel-api) reset_db base campaigns && start_server && node tests/suites/funnel.api.mjs ;;
    funnel-e2e) reset_db base campaigns && start_server && node tests/suites/funnel.e2e.mjs ;;
    transfers-api) reset_db base campaigns && start_server && node tests/suites/transfers.api.mjs ;;
    transfers-e2e) reset_db base campaigns && start_server && node tests/suites/transfers.e2e.mjs ;;
    cadastro-api) reset_db base campaigns && start_server && node tests/suites/cadastro.api.mjs ;;
    cadastro-e2e) reset_db base campaigns && start_server && node tests/suites/cadastro.e2e.mjs ;;
    proposals-api) reset_db base campaigns && start_server && node tests/suites/proposals.api.mjs ;;
    proposals-e2e) reset_db base campaigns && start_server && node tests/suites/proposals.e2e.mjs ;;
    operations-api) reset_db base campaigns && start_server && node tests/suites/operations.api.mjs ;;
    operations-e2e) reset_db base campaigns && start_server && node tests/suites/operations.e2e.mjs ;;
    finance-api) reset_db base campaigns && start_server && node tests/suites/finance.api.mjs ;;
    finance-e2e) reset_db base campaigns && start_server && node tests/suites/finance.e2e.mjs ;;
    finance-panel-api) reset_db base campaigns && start_server && node tests/suites/finance-panel.api.mjs ;;
    payments) reset_db base campaigns && start_server && node tests/suites/payments.api.mjs ;;
    alerts) reset_db base campaigns && start_server && node tests/suites/alerts.e2e.mjs ;;
    ending) reset_db base && start_server && node tests/suites/ending.e2e.mjs ;;
    automations-ev-api) reset_db base campaigns && start_server && node tests/suites/automations-ev.api.mjs ;;
    scheduled-messages-api) local CRON_SECRET_FOR_TEST="test-only-cron-secret"; reset_db base campaigns && start_server && node tests/suites/scheduled-messages.api.mjs ;;
    scheduled-messages-e2e) reset_db base campaigns && start_server && node tests/suites/scheduled-messages.e2e.mjs ;;
    reports-api) reset_db base campaigns && start_server && node tests/suites/reports.api.mjs ;;
    reports-e2e) reset_db base campaigns && start_server && node tests/suites/reports.e2e.mjs ;;
    security-api) reset_db base campaigns && start_server && node tests/suites/security.api.mjs ;;
    pentest-api) reset_db base campaigns && start_server && node tests/suites/pentest.api.mjs ;;
    security-e2e) reset_db base campaigns && start_server && node tests/suites/security.e2e.mjs ;;
    *) echo "unknown suite: $name" >&2; exit 1 ;;
  esac
}

SUITES=("$@")
[ ${#SUITES[@]} -eq 0 ] && SUITES=(schema dashboard-data report-simplified lead-results prospecting-unit audio-ogg-unit dashboard-e2e campaigns-api campaigns-e2e prospecting-api prospecting-e2e contact-images-api catalog-api catalog-e2e fields-api fields-e2e team-api team-e2e access-api access-e2e tasks-api tasks-e2e automations-api automations-e2e conversations-api conversations-e2e atendimento-api atendimento-e2e prospects-api prospects-e2e whatsapp-web-api whatsapp-web-e2e campaign-audience-api campaign-audience-e2e campaign-schedule-api campaign-schedule-e2e campaign-ab-api campaign-ab-e2e clients-api clients-e2e client-followup-api client-followup-e2e dashboard-reports-api dashboard-reports-e2e goals-api goals-e2e media-api media-e2e intelligence-import client-results client-leads reply-notice-api auto-reply-api google-ads-api ai-api ai-e2e funnel-api funnel-e2e transfers-api transfers-e2e cadastro-api cadastro-e2e proposals-api proposals-e2e operations-api operations-e2e finance-api finance-e2e finance-panel-api payments alerts ending success-api automations-ev-api scheduled-messages-api scheduled-messages-e2e reports-api reports-e2e security-api security-e2e pentest-api regression)
# CI runs the suites in parallel groups (dez/2026): CRM_TEST_SHARD=2/4 runs
# group 2 of 4 (tests/lib/shard.mjs balances them by time); the 4 groups
# together run every suite.
if [ -n "${CRM_TEST_SHARD:-}" ]; then
  read -r -a SUITES <<< "$(node tests/lib/shard.mjs "$CRM_TEST_SHARD" "${SUITES[@]}")"
fi
for s in "${SUITES[@]}"; do run_suite "$s"; done
echo
echo "ALL SUITES PASSED (${SUITES[*]})"
