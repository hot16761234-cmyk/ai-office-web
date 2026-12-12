# AI 비서실 — 웹 (Public · GitHub Pages)

피클 AI와 메타 뮤즈가 같은 대화방에서 번갈아 답하는 화면입니다.
정적 파일만 있어서 GitHub Pages에 그대로 올리면 됩니다.

## 1. 채울 값 두 개 (`config.js`)

```js
window.APP_CONFIG = {
  GOOGLE_CLIENT_ID: "…apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

`RELAY_SHARED_KEY` 같은 비밀값은 **이 저장소에 절대 넣지 않습니다.**
브라우저는 Google 로그인으로 받은 24시간 세션 토큰(sessionStorage 보관)만 사용합니다.

## 2. 올리기

1. GitHub에 `ai-office-web` 이름의 **Public** 저장소를 만듭니다.
2. 이 폴더의 파일을 그대로 올립니다. (`config.js` 포함)
3. Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)` → Save.
4. 잠시 뒤 `https://<계정>.github.io/ai-office-web/` 주소가 열립니다.
5. Google Cloud OAuth 클라이언트의 **승인된 JavaScript 원본**에 위 주소를 추가합니다.
   예: `https://hot16761234.github.io`

## 3. 화면

- **비서실 지시** — 대상을 고르고(피클 AI / 메타 뮤즈) 한 번만 질문합니다.
  25초마다 새 답변을 확인하고, 화면에 답이 뜨는 즉시 `ack`를 보냅니다.
- **에이전트 채팅방** — 28초마다 피드를 동기화합니다. 말풍선 대화, `정리` / `되돌리기`는
  이 화면에서만 보입니다.
  - 보내기 방식: `💬 1회 질문` 또는 `🤝 자동 회의`
  - 자동 회의를 켜면 `4턴 / 6턴 / 8턴` 알약이 나오고(기본 4턴), 고른 값이 `meeting_turns`로 전송됩니다.
  - 선택한 방식·턴 수·대상은 `sessionStorage`에 저장돼 새로고침해도 유지됩니다.

## 4. 말하는 사람 구분

| 화자 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI | 왼쪽 (아바타 🥒) | 민트 |
| 메타 뮤즈 | 왼쪽 (아바타 🔮) | 연보라 |

2턴 이후의 중계문은 노란 말풍선 대신 가운데 한 줄
`🤝 회의 2/4 · 피클AI에게 전달 중` 배지로 접히고, 누르면 인용된 원문이 펼쳐집니다.
1턴 머리말 `[자동 회의 n/m] 주제:`는 화면에서 걷어내고 주제만 보여 줍니다.

## 5. 문제가 생기면

- **로그인 버튼이 안 보임** — `config.js` 값이 비어 있거나 `YOUR-...` 그대로입니다.
- **403 email_not_allowed** — 릴레이의 `ALLOWED_EMAILS`에 이 계정이 없습니다.
- **CORS 오류** — 릴레이의 `ALLOWED_ORIGINS`에 Pages 주소를 넣습니다 (`*`는 테스트용).
- **429** — 분당 요청 제한입니다. 화면이 `Retry-After`초 뒤 자동으로 다시 시도합니다.
- 390px 폭까지 확인했습니다.
