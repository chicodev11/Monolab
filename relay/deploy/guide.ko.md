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

여기부터 4번이 끝날 때까지 로그인과 팀 기능이 멈춰요.

PC의 `worker` 폴더에서 새 `ADMIN_TOKEN`(32자 이상)을 넣고 Worker를 멈춤 상태로 올려요.

```
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy --var PAUSED:1
```

서버에서 데이터를 받아요. 물어보면 방금 넣은 `ADMIN_TOKEN`을 붙여 넣어요.

```
bash /root/vps/relay/deploy/from-worker.sh https://mnlab.cc
```

표마다 옮긴 줄 수가 나오면 된 거예요. 도중에 실패하면 서버 데이터는 그대로예요.

## 3. 주소 돌리기

1. Cloudflare → Workers → `monolab-accounts` → 도메인에서 `mnlab.cc`와 `www.mnlab.cc`를 빼요.
2. DNS에 `A` 레코드를 `mnlab.cc`, `www`, `*` 세 개 만들어요. 값은 서버 IPv4, 프록시는 끔(회색 구름).
3. 서버에서 `systemctl restart caddy`.

업체 방화벽이 있으면 80/tcp, 443/tcp, 25565/tcp, 7843/udp를 열어요.

## 4. 확인하기

- `https://mnlab.cc`와 `https://mnlab.cc/v2/keys`가 열리는지
- 앱에서 로그인이 남아 있고 팀이 보이는지

문제가 있으면 3번의 `A` 레코드를 지우고 `worker` 폴더에서 `npx wrangler deploy`를 실행하면 돌아가요.
그사이 VPS에서 바뀐 내용은 돌아오지 않아요.

## 중계를 다시 켤 때

서버 쪽은 1번에서 같이 설치돼요. 앱은 따로 고쳐서 새 버전을 내야 해요.

- `src-tauri/src/network/names.rs`: `PROXY_ADDR`를 새 서버 IP로
- `src/components/servers/NamesCard.tsx`: 중계 고르기 되살리기(`e65c0c85`에서 지움)
- `src-tauri/src/monolink/direct.rs`, `node/src/main.rs`: iroh 중계를 `https://mnlab.cc`로 돌릴지 정하기
