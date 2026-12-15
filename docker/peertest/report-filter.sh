#!/usr/bin/env bash
# The nightly drill's report filter (docs/agents/peer-test-centre.md「每夜演練」): copies from stdin to stdout ONLY the lines that are,
# whole, one of the templates in report-templates.txt (beside this file); every other line is left out.
#
#   report-filter.sh <code-dir> < drill-output > report-lines
#
# <code-dir> is the checkout whose scripts printed the output: the slots' vocabularies come from it — table and column names from
# schema.sql and the migrations (CREATE TABLE names; a name followed by a type inside a CREATE TABLE block; ADD COLUMN; never the
# words of a comment or a function body), snapshot labels from
# packages/backend/src/spine/snapshotTables.json, the count/structure labels from packages/backend/scripts/drillInvariants.ts.
# Matching is GNU grep -P (PCRE2) on bytes: the Chinese in a template is a literal byte sequence, so no locale is needed.
# The self-test: packages/backend/src/test/guards/nightlyReportFilter.guard.test.ts.
set -euo pipefail
code=${1:?usage: report-filter.sh <code-dir> < output}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
templates=${REPORT_TEMPLATES:-$here/report-templates.txt}
export LC_ALL=C

words() { grep -E '^[a-z][a-z0-9_.]*$' | sort -u | paste -sd'|'; }
sql=("$code/packages/backend/db/schema.sql" "$code"/packages/backend/db/migrations/*.sql)
tables=$(cat "${sql[@]}" | sed -nE 's/^ *CREATE TABLE (IF NOT EXISTS )?(public\.)?"?([a-z_][a-z0-9_]*)"? *\(.*/\3/Ip' | words)
# a column: a line in a CREATE TABLE block that is a name followed by a type, or ADD COLUMN <name> (never a comment's words)
types='uuid|text|bigint|bigserial|integer|int|int4|int8|smallint|serial|boolean|bool|jsonb|json|timestamptz|timestamp|date|time|real|double|numeric|bytea|vector|tsvector|character|varchar|char|inet|interval|regclass|oid'
columns=$( { cat "${sql[@]}" | sed -nE "/CREATE TABLE/I,/^ *\);/{s/^ +\"?([a-z_][a-z0-9_]*)\"? +($types)([ (,\[]|\$).*/\1/Ip}"
             cat "${sql[@]}" | grep -oiE 'ADD COLUMN (IF NOT EXISTS )?"?[a-z_][a-z0-9_]*' | sed -E 's/.* "?//'; } | words)
labels=$(grep -oE '"(label|table)": *"[^"]*"' "$code/packages/backend/src/spine/snapshotTables.json" | sed -E 's/.*"([^"]*)"$/\1/' | words)
stamp_parts="table|row|field|origin|seq|wall|counter|author|device|deleted|saw|meta|parts|gen|gen_other|heads"
drill_labels=$(grep -oE 'label: "[^"]+"' "$code/packages/backend/scripts/drillInvariants.ts" | sed -E 's/^label: "(.*)"$/\\Q\1\\E/' | sort -u | paste -sd'|')
[ -n "$tables" ] && [ -n "$columns" ] && [ -n "$labels" ] && [ -n "$drill_labels" ] || { echo "report-filter: could not read the vocabularies from $code" >&2; exit 2; }
names=$(printf '%s|%s|%s|%s' "$tables" "$columns" "$labels" "$stamp_parts" | tr '|' '\n' | sort -u | paste -sd'|' | sed 's/\./\\./g')

# The slots, defined once (PCRE subroutines) and called by name from the templates.
define="(?(DEFINE)
(?<U>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})
(?<H>#[0-9a-f]{10})
(?<N>[0-9]{1,15})
(?<I>(?:$names)(?![a-z0-9_.]))
(?<TABLE>(?:$tables))
(?<KA>(?&U)|(?&H)|[0-9a-f]{6,12}(?![0-9a-z])|\\*|(?&I))
(?<KP>(?&KA)(?:/(?&KA))*)
(?<K>(?&KP)(?: / (?&KP))*)
(?<IDS>(?:(?&U)|(?&N))(?:, (?:(?&U)|(?&N)))*(?: …（共 (?&N)）)?)
(?<HS>(?&H)(?:, (?&H))*(?: …（共 (?&N)）)?)
(?<LABEL>$drill_labels)
(?<M>[0-9]{3}_[a-z0-9_]+)
(?<C>[0-9A-Z]{5}|[a-z]+(?:_[a-z]+)+|no code)
(?<CT>(?&TABLE)_[a-z0-9_]+_(?:fkey|pkey|key|check|excl))
(?<R>(?&C)(?:, table (?&I))?(?:, constraint (?&CT))?)
(?<P>/srv/onden-peertest/nightly/work/[A-Za-z0-9._/-]+)
(?<DECL>(?:migration (?&N)|PDF 頁面轉換（(?&N) 則）)(?:、(?:migration (?&N)|PDF 頁面轉換（(?&N) 則）))*)
(?<NAME>[a-z][a-z_-]*)
)"
shopt -u patsub_replacement 2>/dev/null || true   # bash 5.2: an & in ${t//…/…}'s replacement would mean the match
alts=()
while IFS= read -r t; do
  case $t in ''|'#'*) continue ;; esac
  [ "$t" = '{EMPTY}' ] && t=''
  for s in U H N I K IDS HS LABEL M C CT R P DECL NAME; do t=${t//\{$s\}/(?&$s)}; done
  alts+=("$t")
done < "$templates"
pattern="^$(printf '%s' "$define" | tr -d '\n')(?:$(IFS='|'; printf '%s' "${alts[*]}"))\$"
rc=0; grep -aP -- "$pattern" || rc=$?
[ "$rc" -le 1 ] || { echo "report-filter: grep -P failed ($rc): nothing passes" >&2; exit 2; }   # 1 is only "no line matched"
