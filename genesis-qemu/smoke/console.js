(function () {
  const text = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value == null || value === '' ? '—' : String(value);
  };
  window.genesisRenderConsole = function (report) {
    if (!report) return;
    const live = report.liveDiag || {};
    text('stage', report.stage);
    text('beat', report.heartbeatCount || 0);
    text('cpu-owner', live.runningOwner ?? report.cpuOwnerIndex ?? '—');
    text('tb0', live.providerTb0 || report.liveDiag?.providerTb0 || 0);
    text('tb1', live.providerTb1 || 0);
    text('grants', report.cpuGrants || live.grants || 0);
    text('fills', report.ramProviderFills || report.ramFills || 0);
    text('commits', report.ramCommits || 0);
    text('ram-replicas', report.ramReplicasAfterRepair ?? report.ramReplicasAfterLoss ?? (report.ramBackend === 'genesis-provider-cache' ? 5 : '—'));
    text('reads', report.reads || 0);
    text('storage-replicas', report.replicasAfterRepair ?? report.replicasBefore ?? '—');
    text('operation', report.operation || (report.providerMode === 'standalone' ? 'standalone' : '—'));
    const hardware = report.hardware || window.genesisLocalHardware;
    text('local-cpu', hardware?.cpu?.vcpus);
    text('local-ram', hardware?.ram?.bytes ? Math.round(hardware.ram.bytes / 1048576) + ' MiB' : '—');
    text('peers', report.collective?.enrolled?.length || 0);
    const join = document.getElementById('join');
    if (join && report.stage === 'passed' && report.providerMode === 'standalone') {
      join.textContent = report.discoveryStarted
        ? 'Guest is running on this device. No second device is required. Peer join link: ' + (report.joinUrl || '')
        : (report.discoveryError || 'Guest is running on this device. Discovery starts only when a tracker is reachable.');
    }
    const ready = report.stage === 'running' || report.stage === 'passed';
    for (const id of ['drop-ram', 'lose-ram', 'repair-ram', 'lose-cpu', 'repair-cpu', 'lose-storage', 'repair-storage']) {
      const button = document.getElementById(id);
      if (button) button.disabled = !ready || typeof window.genesisHardware?.disconnectRam !== 'function';
    }
  };
  function bind(id, method) {
    const button = document.getElementById(id);
    if (!button) return;
    button.onclick = async () => {
      if (!window.genesisHardware) return;
      button.disabled = true;
      try { await window.genesisHardware[method](); }
      catch (error) {
        const note = document.getElementById('note');
        if (note) note.textContent = String(error?.message || error);
      }
      window.genesisRenderConsole(window.genesisBootReport);
    };
  }
  bind('drop-ram', 'dropRamCache');
  bind('lose-ram', 'disconnectRam');
  bind('repair-ram', 'replaceRam');
  bind('lose-cpu', 'disconnectCpu');
  bind('repair-cpu', 'replaceCpu');
  bind('lose-storage', 'disconnectStorage');
  bind('repair-storage', 'repairStorage');
})();
