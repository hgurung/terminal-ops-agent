// Read-only access to InfluxDB. Only the `sensor_reading` measurement is ever
// queried: the `fault_truth` answer key stays invisible to the agent.

import { InfluxDB } from '@influxdata/influxdb-client';

export function createInfluxSource({ url, token, org, bucket }) {
  const queryApi = new InfluxDB({ url, token, timeout: 10_000 }).getQueryApi(org);

  return {
    describe: () => `InfluxDB at ${url}, bucket "${bucket}"`,

    // All readings for one sensor in the last `minutes`, oldest first.
    // `sensorId` must already be validated against the known sensor list.
    async history(sensorId, minutes) {
      const flux = `
        from(bucket: "${bucket}")
          |> range(start: -${minutes}m)
          |> filter(fn: (r) => r._measurement == "sensor_reading" and r._field == "value" and r.sensor_id == "${sensorId}")
          |> keep(columns: ["_time", "_value"])
          |> sort(columns: ["_time"])`;
      const rows = await queryApi.collectRows(flux);
      return rows.map((r) => ({ time: new Date(r._time), value: Number(r._value) }));
    },

    // The latest reading of every sensor seen in the last `minutes`.
    async latest(minutes) {
      const flux = `
        from(bucket: "${bucket}")
          |> range(start: -${minutes}m)
          |> filter(fn: (r) => r._measurement == "sensor_reading" and r._field == "value")
          |> group(columns: ["sensor_id"])
          |> last()
          |> keep(columns: ["sensor_id", "_time", "_value"])`;
      const rows = await queryApi.collectRows(flux);
      return new Map(rows.map((r) => [r.sensor_id, { time: new Date(r._time), value: Number(r._value) }]));
    },
  };
}
