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
    text('tb0', live.providerTb0 || 0);
    text('tb1', live.providerTb1 || 0);
    text('grants', report.cpuGrants || live.grants || 0);
    text('fills', report.ramProviderFills || report.ramFills || 0);
    text('commits', report.ramCommits || 0);
    text('ram-replicas', report.ramReplicasAfterRepair ?? report.ramReplicasAfterLoss ?? (report.ramBackend === 'genesis-provider-cache' ? 5 : '—'));
    text('reads', report.reads || 0);
    text('storage-replicas', report.replicasAfterRepair ?? report.replicasBefore ?? '—');
    const ready = report.stage === 'running' || report.stage === 'passed';
    for (const id of ['drop-ram', 'lose-ram', 'repair-ram', 'lose-cpu', 'repair-cpu', 'lose-storage', 'repair-storage']) {
      const button = document.getElementById(id);
      if (button) button.disabled = !ready || !window.genesisHardware;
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
