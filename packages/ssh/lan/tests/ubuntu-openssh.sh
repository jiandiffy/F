#!/usr/bin/env bash
# Run only on a disposable Ubuntu GitHub runner with F installed from the .deb.
set -euo pipefail
umask 077

if (( EUID != 0 )); then
  [[ "$GITHUB_ACTIONS" == true && "$RUNNER_OS" == Linux ]]
  [[ -x /usr/bin/f && -x /usr/sbin/sshd ]]
  python3 - "$0" <<'PY'
import pathlib, subprocess, sys, tempfile

script = pathlib.Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory(prefix='f-lan-', dir='/tmp') as root:
    subprocess.run(['node', script.with_name('accounts.mjs'), root], check=True)
    subprocess.run(['sudo', '-n', 'unshare', '--mount', '--propagation', 'private',
                    '--', '/bin/bash', script, root], check=True)
PY
  exit
fi

box=$1
[[ "$box" == /tmp/f-lan-* && -d "$box" && "$SUDO_USER" != root ]]
[[ "$(readlink /proc/self/ns/mnt)" != "$(readlink /proc/1/ns/mnt)" ]]
user=$SUDO_USER
home=$(getent passwd "$user" | cut -d: -f6)
[[ "$home" == /home/* && -d "$home" ]]
cd "$box"
sender="sender-${box##*/}"
receiver="receiver-${box##*/}"
server_pid=
created_run_dir=no
cleanup() {
  local status=$?
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" || true
  fi
  if (( status != 0 )) && [[ -f sshd.log ]]; then cat sshd.log >&2; fi
  ip netns delete "$sender" || true
  ip netns delete "$receiver" || true
  if [[ "$created_run_dir" == yes ]]; then rmdir /run/sshd; fi
}
trap cleanup EXIT

# Both namespaces have only loopback and one endpoint of a private veth pair.
ip netns add "$sender"
ip netns add "$receiver"
ip -n "$sender" link add client0 type veth peer name server0
ip -n "$sender" link set server0 netns "$receiver"
ip -n "$sender" addr add 10.17.28.1/30 dev client0
ip -n "$receiver" addr add 10.17.28.2/30 dev server0
ip -n "$sender" link set client0 up
ip -n "$receiver" link set server0 up
ip -n "$sender" link set lo up
ip -n "$receiver" link set lo up

# ssh reads the passwd home. Mask it only inside this private mount namespace.
mkdir -p home/.ssh
ssh-keygen -q -t ed25519 -N '' -f host
ssh-keygen -q -t ed25519 -N '' -f home/.ssh/id_ed25519
cp home/.ssh/id_ed25519.pub home/.ssh/authorized_keys
printf '[10.17.28.2]:2222 %s\n' "$(cat host.pub)" > home/.ssh/known_hosts
cat > home/.ssh/config <<CONFIG
Host receiver
  HostName 10.17.28.2
  User $user
  Port 2222
  IdentitiesOnly yes
  StrictHostKeyChecking yes
CONFIG
chown -R "$user" home
mount --bind "$box/home" "$home"
cat > serve <<'SERVE'
#!/bin/sh
[ "$SSH_ORIGINAL_COMMAND" = 'f lan serve' ] || exit 2
exec /usr/bin/f lan serve
SERVE
chmod 755 serve
cat > sshd.conf <<CONFIG
Port 2222
ListenAddress 10.17.28.2
HostKey $box/host
PidFile $box/sshd.pid
AllowUsers $user
PermitRootLogin no
UsePAM yes
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
DisableForwarding yes
PermitTTY no
StrictModes yes
SetEnv F_USER_DATA_DIRECTORY=$box/receiver
ForceCommand $box/serve
CONFIG
if [[ ! -d /run/sshd ]]; then
  mkdir -m 755 /run/sshd
  created_run_dir=yes
fi
ip netns exec "$receiver" /usr/sbin/sshd -t -f "$box/sshd.conf"
ip netns exec "$receiver" /usr/sbin/sshd -D -e -f "$box/sshd.conf" 2>sshd.log &
server_pid=$!
for _ in {1..100}; do
  kill -0 "$server_pid"
  if ip netns exec "$receiver" ss -H -lnt 'sport = :2222' | grep -q '10.17.28.2:2222'; then break; fi
  sleep 0.1
done
ip netns exec "$receiver" ss -H -lnt 'sport = :2222' | grep -q '10.17.28.2:2222'

lan() {
  local network=$1 role=$2
  shift 2
  ip netns exec "$network" runuser -u "$user" -- env -i HOME="$home" USER="$user" LANG=C.UTF-8 \
    PATH=/usr/bin:/bin F_USER_DATA_DIRECTORY="$box/$role" /usr/bin/f lan "$@"
}
expect_rejection() {
  local pattern=$1 output
  shift
  if output=$(lan "$@" 2>&1); then echo "Unexpected success" >&2; exit 1; fi
  printf '%s\n' "$output" | grep -F "$pattern"
}
lan "$receiver" receiver enable
lan "$sender" sender ping receiver
lan "$sender" sender send receiver "电脑间的测试消息"
lan "$receiver" receiver inbox | grep -F "电脑间的测试消息"
lan "$sender" sender exec receiver /usr/bin/uname -s | grep -Fx Linux
expect_rejection "同一 ChatGPT 账号" "$sender" other ping receiver
lan "$receiver" receiver disable
expect_rejection 'f lan enable' "$sender" sender ping receiver
