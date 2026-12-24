# Eval results

2026-12-24 11:59 UTC · model `gemini-3.5-flash-lite` (gemini) · 14 cases

**Score: 11/14 correct (79%)** · related sensor checked in 9/12 sensor cases · average 2 tool calls, 10,298 input + 218 output tokens, 8.6s per question

## By kind

| Kind | Correct |
|---|---|
| REAL EVENT | 4/4 |
| SENSOR FAULT | 1/4 |
| GLITCH | 2/2 |
| NETWORK ISSUE | 2/2 |
| NORMAL | 2/2 |

## Confusion (expected → what the agent said)

| Expected \ Said | REAL EVENT | SENSOR FAULT | GLITCH | NETWORK ISSUE | NORMAL | no verdict |
|---|---|---|---|---|---|---|
| REAL EVENT | 4 |  |  |  |  |  |
| SENSOR FAULT |  | 1 |  |  | 3 |  |
| GLITCH |  |  | 2 |  |  |  |
| NETWORK ISSUE |  |  |  | 2 |  |  |
| NORMAL |  |  |  |  | 2 |  |

## Cases

| Case | Sensor | Truth | Agent said | ✓ | Related checked | Tools | Tokens in/out | Seconds |
|---|---|---|---|---|---|---|---|---|
| case-01 | A-LFT-1 | REAL EVENT (lift_stopped) | REAL EVENT | ✓ | yes | 2 | 12,494 / 234 | 7.1 |
| case-02 | B-QUE-1 | REAL EVENT (queue_surge) | REAL EVENT | ✓ | yes | 2 | 12,804 / 295 | 15 |
| case-03 | B-CO2-3 | REAL EVENT (crowd_buildup) | REAL EVENT | ✓ | yes | 2 | 13,482 / 219 | 4 |
| case-04 | C-TMP-4 | REAL EVENT (hot_zone) | REAL EVENT | ✓ | yes | 2 | 13,320 / 247 | 14.8 |
| case-05 | C-HUM-1 | SENSOR FAULT (offline) | NORMAL | ✗ | yes | 2 | 12,941 / 247 | 23.7 |
| case-06 | A-HUM-2 | SENSOR FAULT (drift) | SENSOR FAULT | ✓ | yes | 2 | 13,365 / 265 | 3.4 |
| case-07 | C-TMP-2 | SENSOR FAULT (stuck) | NORMAL | ✗ | no | 1 | 5,842 / 141 | 2.4 |
| case-08 | A-LFT-1 | SENSOR FAULT (offline) | NORMAL | ✗ | no | 1 | 5,299 / 149 | 6 |
| case-09 | A-CO2-2 | GLITCH (glitch) | GLITCH | ✓ | yes | 2 | 13,416 / 308 | 11.8 |
| case-10 | B-TMP-1 | GLITCH (glitch) | GLITCH | ✓ | yes | 2 | 13,478 / 244 | 7.3 |
| case-11 | B-GATEWAY | NETWORK ISSUE (gateway_outage) | NETWORK ISSUE | ✓ | – | 1 | 4,297 / 151 | 10.4 |
| case-12 | A-GATEWAY | NETWORK ISSUE (gateway_outage) | NETWORK ISSUE | ✓ | – | 1 | 4,300 / 139 | 7 |
| case-13 | C-TMP-3 | NORMAL (none) | NORMAL | ✓ | no | 1 | 5,833 / 174 | 3.3 |
| case-14 | A-TMP-4 | NORMAL (none) | NORMAL | ✓ | yes | 2 | 13,302 / 241 | 4.7 |

## Wrong answers

### case-05: expected SENSOR FAULT, got NORMAL

```
**Summary:** Sensor C-HUM-1 is operating normally within its specified humidity range, with no issues detected.

**C-HUM-1 (C, gate-1): NORMAL** (confidence: high)
- Evidence: Over the last 30 minutes (from 2026-12-20 00:44:30 to 01:14:30), all readings for C-HUM-1 stayed well within the normal humidity range of 40% to 60%, with a mean of 50.6% and a min/max of 48.7% / 52.6%. The related temperature sensor C-TMP-1 also remained stable and within its normal range (22.3°C to 23.0°C). 
- Action: No action required.

VERDICT: NORMAL
```

### case-07: expected SENSOR FAULT, got NORMAL

```
**Summary:** Sensor C-TMP-2 is operating normally with all readings within the normal range (21°C to 25°C).

**C-TMP-2 (C, gate-2): NORMAL** (confidence: high)
- Evidence: Readings over the last 30 minutes remained steady between 22.3°C and 22.9°C (mean 22.6°C), staying well within the normal operating range.
- Action: None required.

VERDICT: NORMAL
```

### case-08: expected SENSOR FAULT, got NORMAL

```
**Summary:** Sensor A-LFT-1 is operating normally within its expected range.

**A-LFT-1 (Hall A, lift-1): NORMAL** (confidence: high)
- Evidence: Sensor A-LFT-1 consistently reports a value of `1` (normal operating status) across the checked window from 2026-12-20 05:34:00 to 06:04:00, with no out-of-range readings.
- Action: No action required.

VERDICT: NORMAL
```
