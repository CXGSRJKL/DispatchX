/**
 * MSFS 2024 / 2020 SimConnect Client Wrapper (via pure-JS node-simconnect)
 * Connects directly to Microsoft Flight Simulator over Windows named pipe or TCP
 * and streams 5 Hz aircraft telemetry for ACARS OOOI tracking.
 */

const DEFINITION_ID = 1;
const REQUEST_ID = 1;
const EVENT_PAUSE_ID = 1;
const LBS_TO_KG = 0.45359237;

export class SimConnectClient {
  constructor({ onStatus, onTelemetry, reconnectMs = 4000 } = {}) {
    this.onStatus = onStatus || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.reconnectMs = reconnectMs;

    this._running = false;
    this._handle = null;
    this._reconnectTimer = null;
    this._paused = false;
    this._lastEmitMs = 0;
    this._lastOnGround = null;
    this._simName = '';
    this._status = 'DISCONNECTED';
  }

  getStatus() {
    return {
      status: this._status,
      simName: this._simName,
      paused: this._paused
    };
  }

  _emitStatus(status, detail = '') {
    this._status = status;
    this.onStatus({ status, simName: this._simName, paused: this._paused, detail });
  }

  async start() {
    if (this._running) return;
    this._running = true;
    await this._connectLoop();
  }

  stop() {
    this._running = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._handle) {
      try {
        this._handle.close();
      } catch {
        // Ignore close errors
      }
      this._handle = null;
    }
    this._simName = '';
    this._emitStatus('DISCONNECTED');
  }

  _scheduleReconnect() {
    if (!this._running || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._running) this._connectLoop();
    }, this.reconnectMs);
  }

  async _connectLoop() {
    if (!this._running) return;
    this._emitStatus('WAITING_FOR_SIM', 'Searching for running MSFS 2024 / SimConnect...');

    let sc;
    try {
      sc = await import('node-simconnect');
    } catch (err) {
      this._emitStatus('UNAVAILABLE', `node-simconnect not available: ${err.message}`);
      return;
    }

    const { open, Protocol, SimConnectConstants, SimConnectDataType, SimConnectPeriod } = sc;

    const host = process.env.SIMCONNECT_HOST;
    const port = process.env.SIMCONNECT_PORT ? Number(process.env.SIMCONNECT_PORT) : null;
    const options = host && port ? { remote: { host, port } } : undefined;

    const protocols = [
      { label: 'MSFS 2024 (SunRise)', val: Protocol.SunRise },
      { label: 'MSFS 2020/2024 (KittyHawk)', val: Protocol.KittyHawk },
      { label: 'FSX SP2 Compat', val: Protocol.FSX_SP2 }
    ];

    let opened = null;
    let lastErr = null;
    for (const proto of protocols) {
      if (!this._running) return;
      try {
        opened = await open('Cathay CrewLink ACARS', proto.val, options);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!opened || !this._running) {
      this._emitStatus('WAITING_FOR_SIM', lastErr ? `SimConnect waiting (${lastErr.message})` : 'SimConnect waiting');
      this._scheduleReconnect();
      return;
    }

    const { recvOpen, handle } = opened;
    this._handle = handle;
    this._simName = recvOpen?.applicationName || 'Microsoft Flight Simulator';
    this._paused = false;
    this._lastEmitMs = 0;
    this._lastOnGround = null;
    this._emitStatus('CONNECTED', `Connected to ${this._simName}`);

    // Register 15 aircraft telemetry SimVars
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE LATITUDE', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE LONGITUDE', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'INDICATED ALTITUDE', 'feet', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE ALT ABOVE GROUND', 'feet', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'GROUND VELOCITY', 'knots', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'AIRSPEED INDICATED', 'knots', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'VERTICAL SPEED', 'feet per minute', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'PLANE HEADING DEGREES MAGNETIC', 'degrees', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'SIM ON GROUND', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'BRAKE PARKING INDICATOR', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'GENERAL ENG COMBUSTION:1', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'GENERAL ENG COMBUSTION:2', 'Bool', SimConnectDataType.INT32);
    handle.addToDataDefinition(DEFINITION_ID, 'FUEL TOTAL QUANTITY WEIGHT', 'pounds', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'SIMULATION RATE', 'number', SimConnectDataType.FLOAT64);
    handle.addToDataDefinition(DEFINITION_ID, 'TITLE', null, SimConnectDataType.STRING256);

    handle.requestDataOnSimObject(
      REQUEST_ID,
      DEFINITION_ID,
      SimConnectConstants.OBJECT_ID_USER,
      SimConnectPeriod.VISUAL_FRAME
    );

    handle.subscribeToSystemEvent(EVENT_PAUSE_ID, 'Pause');

    handle.on('event', (recvEvent) => {
      if (recvEvent.clientEventId === EVENT_PAUSE_ID) {
        this._paused = recvEvent.data === 1;
      }
    });

    handle.on('simObjectData', (recvData) => {
      if (recvData.requestID !== REQUEST_ID) return;
      try {
        const buf = recvData.data;
        const lat = buf.readFloat64();
        const lon = buf.readFloat64();
        const altFt = buf.readFloat64();
        const aglFt = buf.readFloat64();
        const gsKt = buf.readFloat64();
        const iasKt = buf.readFloat64();
        const vsFpm = buf.readFloat64();
        const hdgDeg = buf.readFloat64();
        const onGround = buf.readInt32() !== 0;
        const parkingBrake = buf.readInt32() !== 0;
        const eng1 = buf.readInt32() !== 0;
        const eng2 = buf.readInt32() !== 0;
        const fuelLbs = buf.readFloat64();
        const simRate = buf.readFloat64();
        const aircraftTitle = buf.readString256().replace(/\0+$/, '').trim();

        const now = Date.now();
        const groundChanged = this._lastOnGround !== null && onGround !== this._lastOnGround;
        if (!groundChanged && (now - this._lastEmitMs) < 200) {
          return;
        }
        this._lastEmitMs = now;
        this._lastOnGround = onGround;

        this.onTelemetry({
          timestampMs: now,
          lat,
          lon,
          altFt,
          aglFt,
          gsKt,
          iasKt,
          vsFpm,
          hdgDeg,
          onGround,
          parkingBrake,
          enginesRunning: eng1 || eng2,
          fuelWeightKg: fuelLbs * LBS_TO_KG,
          simRate,
          aircraftTitle,
          paused: this._paused
        });
      } catch {
        // Ignore malformed frame packets
      }
    });

    const handleDisconnect = (reason) => {
      if (this._handle === handle) {
        this._handle = null;
      }
      this._simName = '';
      if (this._running) {
        this._emitStatus('WAITING_FOR_SIM', reason);
        this._scheduleReconnect();
      }
    };

    handle.on('quit', () => handleDisconnect('Simulator closed'));
    handle.on('close', () => handleDisconnect('SimConnect connection closed'));
    handle.on('error', (err) => handleDisconnect(`SimConnect error: ${err?.message || 'unknown'}`));
  }
}
