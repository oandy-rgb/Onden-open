#!/usr/bin/env bash
# buildPostgresImage.sh <tag> [context]: builds the test Postgres image, up to three times. The build downloads its base image
# and packages from other people's servers; one refused download (Docker Hub answered 502 on 2026-12-31) turned a whole
# batch red before a single test ran. Only the download is tried again: no test runs here, and a broken Dockerfile still
# fails, three times.
set -u
tag=$1; context=${2:-./docker/postgres}
for wait in 10 30 0; do
  docker build -t "$tag" "$context" && exit 0
  [ "$wait" = 0 ] || { echo "the image did not build; trying again in ${wait}s"; sleep "$wait"; }
done
echo "the image did not build in three tries"; exit 1
