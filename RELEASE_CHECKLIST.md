# App release -> hub registry checklist (hub v93, 2026-12-16)

Jad (audit B5): har app release ke liye manual hub kadam chahiye tha;
2.0.5 ke baad woh chhoot gaya, hub 2.0.4 par atka raha. Ye checklist
har APK delivery ke saath chalegi — ek bhi kadam baki ho to release
"hub par live" nahi kahlayegi.

## Kadam (kram se)
1. [ ] APK final: versionName/versionCode, size_bytes, SHA-256 pakka
       (CI artifact se, andaz se kabhi nahi).
2. [ ] APK hosting: file aisi jagah jahan bina Google login download
       ho. **Faisla user ka pending hai (2026-12-16): public
       release-only GitHub repo (source private) ya Drive
       anyone-reader.** Faisla bina metadata aage mat badhao —
       download_url jhootha hoga.
3. [ ] D1 migration `d1/migrations/NNNN_releaseXXX_*.sql`:
       purana `is_current=0`, naya row `rel-<version>` current,
       changelog me `;` nahi (splitter suraksha), aakhir me
       `d1_migrations` row. Pattern: 0066.
4. [ ] `src/site.ts` fallback constants (APK_VERSION/SIZE/SHA256/
       DOWNLOAD_URL + changelog bullets) naye release par.
5. [ ] Hub VERSION bump (`src/hub.ts` + `src/site.ts` footer/default)
       aur version-asserting tests.
6. [ ] `python3 scripts/check_release_freshness.py <version> <vc>`
       — STALE aaye to ruk jao.
7. [ ] `npm test` + `npx tsc --noEmit` saaf.
8. [ ] PR -> merge -> `scripts/check_server_tip.py` IDENTICAL.
9. [ ] D1 migration apply (Cloudflare /query, ek statement ek baar,
       comment strip + string-aware split).
10. [ ] Hub deploy (`scripts/deploy_omnijarvis_hub.py`).
11. [ ] Live gate samay ke saath: `/`, `/health`, `/download`,
        `/licence/login` 200; `/download` naya version dikhaye;
        `/api/app/update?version_code=<purana>` update_available
        true, naye vc par false.
12. [ ] Report pehle (kya tick, kya baki), phir delivery ghoshna.
        Code-complete / landed / deployed / phone-verified alag-alag.

## Abhi ki sthiti (2026-12-16)
Hub download = 2.0.4 vc169 (sach, jhootha update nahi kiya gaya).
Latest delivered app = 2.0.9 vc174. Kadam 2 (hosting faisla) user ke
paas pending hai; woh milte hi 3-11 ek batch me honge.
