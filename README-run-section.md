## Run it locally

Requires Docker Desktop.

```bash
cp .env.example .env        # then change INFLUX_PASSWORD and INFLUX_TOKEN
docker compose up -d --build
docker compose logs -f simulator
```

- InfluxDB UI: http://localhost:8086 (log in with INFLUX_USER / INFLUX_PASSWORD)
- MQTT broker: localhost:1883. Watch the raw stream with
  `docker compose exec mosquitto mosquitto_sub -t 'terminal/#' -v`

### What's in the data
- 39 sensors across Halls A–C: temperature, humidity, CO2, security queues, lifts
- One reading per sensor every 15 s, following a daily passenger pattern (Singapore time)
- Injected faults, seeded so runs repeat: real events (queue surges, hot zones, lift stops)
  and sensor failures (drift, stuck values, sensors going offline)
- Fault ground truth is stored separately (`fault_truth`) to score the agent later; the agent never sees it
