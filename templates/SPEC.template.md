# SPEC.md

## Goal
- (이번 작업의 목표 1~2줄)

## Steps
상태: `[ ]` 시작 전, `[-]` 진행 중, `[?]` 확인 대기, `[x]` 완료. 상태는 팀장만 바꾼다.
허용 파일 경로는 이 작업 폴더 기준(작업명이 `harness`면 관제탑 루트 기준), 완료 체크는 관제탑 루트에서 실행된다.
종류: execute, review, analyze, lead(팀장이 직접 수행)

### [ ] 1. 구현 이름 (execute)
- 수정 허용 파일: `src/example.js`
- 완료 체크: `cd projects/작업명 && node --test`

### [ ] 2. 리뷰 (review)
- 수정 허용 파일: 없음(읽기 전용)
- 완료 체크: reviewer가 LGTM을 반환한다.

## Out of Scope
- (건드리지 말아야 할 범위)
