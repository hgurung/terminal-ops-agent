# Terminal Ops Agent

An AI agent that answers operators' questions about live airport-terminal sensor data — and drafts the incident note.

## The problem
Terminal operations teams get hundreds of sensor alerts a day: temperature, queues, lifts, air quality.
Most are noise. When one matters, someone has to dig through dashboards to work out why it fired.
This project tests whether an agent can do that digging: read the live data, explain the alert, and say what to check first.

## How it works
Simulated sensors → MQTT (Mosquitto) → InfluxDB → Tool server (MCP) → Agent → Answer + incident note

- **Sensor simulator** (Node.js): publishes readings every 15 s for ~40 sensors across 3 halls, with injected faults.
- **MQTT + InfluxDB**: the same pattern used in production IoT monitoring.
- **Tool server**: gives the agent three tools: sensor history, active alerts, normal ranges.
- **Agent**: answers in plain language, cites the readings it used, and says so when data is missing.

## What it must answer (eval set, draft)
1. Why did the Hall B security-queue alert fire at 14:05?
2. Which sensors went offline in the last hour?
3. Is Gate C temperature trending up, and since when?
4. Which of today's alerts were most likely false alarms, and why?
5. Lift L4 stopped twice this morning. What was happening in that zone each time?
6. Compare Hall A air quality now with the same hour yesterday.
7. Which readings look like a failing sensor rather than a real problem?
8. Summarise the last 30 minutes for the duty manager in five lines.
9. Draft an incident note for the 14:05 alert.
10. Hall B temperature keeps rising. What should be checked first?

**Rules:** never invent a reading; if data is missing or stale, say so.

## Status
- [x] Design (this README)
- [ ] Data pipeline (docker-compose)
- [ ] Tool server
- [ ] Agent
- [ ] Evals, cost log, AWS deploy, demo