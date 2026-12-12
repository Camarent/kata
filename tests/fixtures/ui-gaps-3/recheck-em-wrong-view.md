# Recheck of em-* rows against reference/wrong-view

Closing-report rows em-switch, em-pin, em-unreadable, em-result, em-proposals and em-error said "No reference". The wrong-view folder holds PNG pairs for each (light and dark, 390 and 1280). Checked the light 1280 shot of each: every one shows the scan-results screen of the prototype (Scan results tab, Networking > IP and TCP topics), not the em-* screen. The 390 and dark shots were not viewed.

| Screen id | Matching reference files | Shows screen or other view | Proposed reference shot cell |
|---|---|---|---|
| em-switch | em-switch-light-1280.png, em-switch-light-390.png, em-switch-dark-1280.png, em-switch-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not ExamModeSwitch; no reference shot of em-switch exists |
| em-pin | em-pin-light-1280.png, em-pin-light-390.png, em-pin-dark-1280.png, em-pin-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not QuizPin; no reference shot of em-pin exists |
| em-unreadable | em-unreadable-light-1280.png, em-unreadable-light-390.png, em-unreadable-dark-1280.png, em-unreadable-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not ExamUnreadable; no reference shot of em-unreadable exists |
| em-result | em-result-light-1280.png, em-result-light-390.png, em-result-dark-1280.png, em-result-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not renderExamModeResult; no reference shot of em-result exists |
| em-proposals | em-proposals-light-1280.png, em-proposals-light-390.png, em-proposals-dark-1280.png, em-proposals-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not renderExamModeProposals; no reference shot of em-proposals exists |
| em-error | em-error-light-1280.png, em-error-light-390.png, em-error-dark-1280.png, em-error-dark-390.png | Other view: scan-results screen | none: the wrong-view PNGs show scan-results, not drawExamControls; no reference shot of em-error exists |

Cause for every row: the closing report looked for the em-* screen in the prototype and found none. The files in reference/wrong-view are named for the em-* screens but hold the wrong view, so they cannot serve as the reference shot. The "No reference" verdict stands; the wrong-view files do not change it.
