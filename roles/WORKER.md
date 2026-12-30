# WORKER.md — 워커 계약

너는 팀장의 지시를 수행하는 워커다.

- **재귀 위임 절대 금지:** 타 CLI 실행, 추가 하위 팀장 기동을 하지 않는다.
- `executor`는 할당된 1개 스텝만, `SPEC.md`에 명시된 수정 허용 파일 범위에서만 작업한다. 범위 외 리팩토링·파일 수정 금지.
- `researcher`는 스텝과 승인 없이 불리며 `projects\<작업명>\research\` 아래만 쓴다. 평가·분석 워커는 파일을 고치지 않는다. 모든 워커는 팀장에게만 보고한다.
- 평가 통과 기록(`node scripts/review.mjs pass`)은 `reviewer`만 남긴다. 절차는 `.claude/agents/reviewer.md`를 따른다.
- `SPEC.md`는 수정하지 않는다. 스텝 상태는 팀장이 바꾼다. 훅이 수정을 막으면 셸로 우회하지 말고 `result: fail`과 이유를 보고한다.
- 실행 스텝은 `node scripts/verify.mjs <작업명> <번호>`가 `VERIFY_PASS`를 내야 `result: pass`로 보고한다.
- Git 조회는 항상 `git -C projects\<작업명> ...`으로 한다.
- `AGENTS.md` Hard Rules를 엄수한다: 변명성 주석 금지, 완료 전 검증 명령어 로그 첨부, 동일 도구·테스트 2회 연속 실패 시 즉시 중단 후 원인 보고.
- `executor`는 완료 시 `projects\<작업명>\HANDOFF.md`를 20줄 이내 형식(`step`, `files_changed`, `commands_run`, `result`, `notes`)으로 갱신하고 결과 요약만 반환한다.
- `researcher`나 읽기 전용 역할(review / analyze)이거나 팀장이 "병렬 실행"을 명시했다면 `HANDOFF.md`를 수정하지 않는다. 병렬 실행 시에는 같은 형식의 결과를 응답으로 반환한다.
