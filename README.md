# 버킷리스트 100

하고 싶은 100가지를 포스터·3×3 빙고판·사진 카드로 정리하는 웹. 빈칸은 AI 추천으로 채울 수 있어요.

## 구조
- `public/` — 화면(정적 페이지, 아이콘, OG 이미지)
- `api/suggest.js` — 빈칸 추천 서버 함수 (Claude + 다른 사용자들이 많이 적은 항목)
- `lib/` — 저장소(Upstash Redis)와 기본 추천 목록
- `index.html`(루트) — 예전 GitHub Pages 주소용

## Vercel 환경 변수
| 이름 | 설명 |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API 키 (워크스페이스 월 한도 설정 권장) |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Vercel Storage → Upstash Redis 연결 시 자동 등록 |
| `ANTHROPIC_MODEL` | (선택) 기본 `claude-haiku-5-5` |
| `HASH_SALT` | (선택) 익명 ID 해시용 임의 문자열 |

키가 없으면 기본 추천 목록으로, Redis가 없으면 '모두의 추천' 없이 동작해요.

## 개인정보
- 목록과 사진은 각자 브라우저에만 저장돼요.
- 추천을 받을 때 항목 제목만 이름 없이 통계에 쓰이고, 서로 다른 3명 이상이 적은 항목만 다른 사람 추천에 나와요. 연락처·주소처럼 보이는 제목은 통계에서 빠져요.

## 로컬 실행
`npm run dev` → http://localhost:3000
