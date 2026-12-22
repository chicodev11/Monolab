# 계정 서버를 VPS로 옮기기

이 폴더를 그대로 올리면 돼요. Ubuntu 24.04, 메모리 2GB 이상을 권해요.
계정, 팀, 웹사이트, `이름.mnlab.cc`, 중계가 모두 이 서버에서 돌아요.

`keys/`에는 비밀 열쇠가 들어 있어요. 다른 사람에게 주거나 Git에 올리지 마세요.

## 1. 올리고 설치하기

PC의 PowerShell에서, 이 폴더가 있는 곳(`release`)에서 실행해요.

```
scp -r vps root@<서버 IP>:/root/
ssh root@<서버 IP>
```

서버에서 실행해요. 처음에는 빌드에 시간이 걸려요.

```
bash /root/vps/relay/deploy/install.sh
nano /etc/monolab-relay/env
bash /root/vps/relay/deploy/install.sh
```

`env`에 넣을 값:

| 이름 | 어디서 |
|---|---|
| `MONOLAB_DISCORD_CLIENT_SECRET` | Discord Developer Portal → Monolab → OAuth2. 새로 만들면 예전 값은 못 써요 |
| `MONOLAB_ADMIN_USERS` | 관리 페이지를 열 사람의 8자리 번호 |
| `MONOLAB_CLOUDFLARE_TOKEN` | Cloudflare 토큰. mnlab.cc의 DNS 편집 권한만, 이 서버 IPv4에서만 허용 |
| `MONOLAB_CLOUDFLARE_ZONE` | Cloudflare → mnlab.cc → 개요의 Zone ID |

서버의 열쇠가 맞는지 확인해요. 값이 다르면 멈추세요. 앱에서 팀 권한이 거부돼요.

```
monolab-relay --data /var/lib/monolab-relay --grant-pin
curl https://mnlab.cc/v2/keys
```

## 2. 데이터 옮기기

예전 서버가 있으면 `/var/lib/monolab-relay/accounts.db`를 새 서버의 같은 자리로 옮겨요. 옮기는 동안에는 두 서버의 `monolab-relay`를 멈춰요.
새로 시작하면 건너뛰어요.

## 3. 주소 돌리기

1. DNS에 `A` 레코드를 `mnlab.cc`, `www`, `*` 세 개 만들어요. 값은 서버 IPv4, 프록시는 끔(회색 구름).
2. 서버에서 `systemctl restart caddy`.

업체 방화벽이 있으면 80/tcp, 443/tcp, 25565/tcp, 7843/udp를 열어요.

## 4. 확인하기

- `https://mnlab.cc`와 `https://mnlab.cc/v2/keys`가 열리는지
- 앱에서 로그인이 남아 있고 팀이 보이는지
