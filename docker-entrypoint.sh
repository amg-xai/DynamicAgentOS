#!/bin/sh
# Hosts such as Render mount the data disk owned by root. Give it to the agentos user,
# then drop root for good before starting AgentOS.
set -e
if [ "$(id -u)" = "0" ]; then
    mkdir -p /data/.agentos
    chown -R agentos:agentos /data
    # Model allowances (python -m agentos cloud-model) live on the disk too.
    ln -sfn /data/.agentos /app/.agentos
    exec setpriv --reuid=agentos --regid=agentos --init-groups "$@"
fi
exec "$@"
