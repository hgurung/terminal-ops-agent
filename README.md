# Terminal Ops Agent

An AI agent that answers operators' questions about live airport-terminal sensor data — and drafts the incident note.

## The problem
Terminal operations teams get hundreds of sensor alerts a day: temperature, queues, lifts, air quality.
Most are noise. When one matters, someone has to dig through dashboards to work out why it fired —
and whether the terminal really has a problem or a sensor is just lying.
This project tests whether an agent can do that digging: read the live data, explain the alert, and say what to check first.

## How it works
```
Simulated sensors → MQTT (Mosquitto) → Telegraf → InfluxDB → Tool server (MCP) → Agent → Answer + incident note
```

- **Sensor simulator** (Node.js): 39 sensors across 3 halls, a reading every 15 s, with realistic problems injected.
- **MQTT + Telegraf + InfluxDB**: the same pattern used in production IoT monitoring.
- **Tool server (MCP)**: the only way the agent sees the data — three read-only tools.
- **Agent** (Node.js): connects to the tool server over MCP, lets an AI model call the tools in a loop, and answers in plain language with a verdict, evidence and action.

## Run it locally

Requires Docker Desktop and Node.js 22+.

```bash
cp .env.example .env        # then change INFLUX_PASSWORD and INFLUX_TOKEN
docker compose up -d --build
docker compose logs -f simulator
```

- InfluxDB UI: http://localhost:8087 (log in with INFLUX_USER / INFLUX_PASSWORD)
- Watch the raw MQTT stream: `docker compose exec mosquitto mosquitto_sub -t 'terminal/#' -v`

### What's in the data
- 39 sensors across Halls A–C: temperature, humidity, CO2, security queues, lifts
- One reading per sensor every 15 s, following a daily passenger pattern (Singapore time)
- The messiness of real IoT data, seeded so runs repeat:

| Kind | Examples | What it looks like | Right response |
|---|---|---|---|
| Real event | hot zone, crowd build-up, queue surge, lift stopped | Builds up over minutes; related sensors move together (a crowd raises both CO2 and temperature) | Send staff |
| Sensor fault | drift, stuck, offline | One sensor alone: a steady creep, a frozen value, or silence; neighbours stay normal | Send maintenance to the sensor |
| Glitch | a single wild reading | One bad value between normal ones | Ignore unless it repeats |
| Network | gateway outage | Most of a hall goes silent at the same moment | Check the hall gateway or network |
| Message loss | a dropped reading | An occasional missing reading | Nothing; it's normal |

The answer key (`fault_truth` in InfluxDB) records every problem and its kind, to score the agent later. The agent's tools never read it.

## Tool server (MCP)

The agent never queries the database directly. It sees the data only through three read-only tools,
served over the Model Context Protocol (MCP):

| Tool | What it returns |
|---|---|
| `get_normal_ranges` | Normal operating range and unit for each sensor type |
| `get_sensor_history` | One sensor's readings over the last N minutes, with min/max/mean, gaps, missing and repeated values |
| `get_active_alerts` | Sensors out of range, stopped (lifts) or offline right now; hall-wide silences flagged as network issues |

```bash
cd tools
npm install
npm test          # checks the tools against planted problems, no Docker needed
npm run inspect   # opens the MCP Inspector to call the tools by hand against live data
```

![MCP Inspector showing live alerts](docs/inspector-alert.png)

## Agent

```bash
cd agent
npm install
npm test                                      # checks the agent loop with a scripted model, no key needed
npm run ask -- "What's going on in Hall B?"   # asks the real model, using live data
```

The model is set in `.env` (`LLM_PROVIDER`): **Gemini** (free tier), **Ollama** (runs locally, fully offline) or **OpenAI**.
All three speak the same chat-completions format, so switching is one setting, not a code change.

The agent's instructions (`agent/src/prompt.js`) encode how an operator reasons:
check related sensors before deciding, gradual and shared changes are real events, one sensor behaving unnaturally is a fault,
a single wild reading is a glitch, a hall going silent together is the network. It never invents readings.

## Example: diagnosing alerts by hand
Two cases from a live run, the reasoning the agent has to learn:

- **B-TMP-2 below normal (20.5 °C).** It fell steadily from 23 °C to 17.3 °C over 10 minutes while the next gate stayed at 23 °C, then snapped back in one reading. → **Sensor drift**, not a cold gate.
- **B-CO2-2 above normal (1,137 ppm).** CO2 and temperature at the same check-in zone rose together within 30 seconds, over about 2 minutes, then held. → **A real crowd build-up**. The temperature never left its normal range, so it only showed up by checking the related sensor.

## Eval questions (draft)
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
- [x] Design
- [x] Data pipeline (MQTT, Telegraf, InfluxDB, simulator with realistic faults)
- [x] Tool server (MCP)
- [x] Agent (first version)
- [ ] Evals, cost log, AWS deploy, demo
