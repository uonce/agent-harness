---
name: resume-handoff
description: 한도 소진이나 오류로 중단된 이전 세션을 다른 CLI 또는 새 세션에서 안전하게 인계받아 이어갑니다.
disable-model-invocation: true
---

직전 작업이 중단되어 인계받았다. 무엇이든 고치기 전에 아래 순서대로 상태부터 파악해 줘.
1. `SPEC.md`, `HANDOFF.md`, `git status`, `git diff --stat`을 대조한다.
   - 작업 대상이 `projects\<작업명>`이면 해당 폴더의 `SPEC.md`·`HANDOFF.md`와 `git -C projects\<작업명> status` / `diff`를 사용한다.
2. `SPEC.md` 스텝 체크박스를 기준으로 완료된 스텝, 진행 중 멈춘 지점, 아직 손대지 않은 스텝을 5줄 이내로 요약한다.
3. 내가 확인(OK)하면 미완료 지점부터 이어 간다. 팀장은 `roles/LEAD.md`의 흐름대로 작은 수정은 직접 고치고 큰 일은 `executor`에게 맡긴다.
