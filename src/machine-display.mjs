module.exports = { displayGpuTelemetry };

function displayGpuTelemetry(gpus) {
  const gpuNames = Object.keys(gpus);
  const gpuTelemetry = Object.values(gpus);
  const gpuTelemetryFormatted = gpuTelemetry.map(gpu => {
    const gpuName = gpuNames.find(name => name === gpu.name);
    return {
      name: gpuName,
      tempC: gpu.tempC,
      fanPct: gpu.fanPct,
      powerW: gpu.powerW,
      vramUsedGb: gpu.vramUsedGb,
      vramTotalGb: gpu.vramTotalGb
    }
  });
  return gpuTelemetryFormatted;
}
