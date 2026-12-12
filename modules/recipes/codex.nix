{ lib, pkgs, ... }:

let
  approvals = {
    approval_policy = "on-request";
    approvals_reviewer = "auto_review";
  };
  python = pkgs.python3.withPackages (p: [ p.tomlkit ]);
  # Direct launches bypass the shell alias. Codex also edits this file itself.
  setApprovals = pkgs.writeText "codex-approvals.py" ''
    import os
    from pathlib import Path
    from tempfile import NamedTemporaryFile

    import tomlkit

    path = Path.home() / ".codex" / "config.toml"
    if path.is_symlink():
        raise SystemExit(f"Refusing to replace symlink: {path}")
    path.parent.mkdir(mode=0o700, exist_ok=True)
    original = path.read_text() if path.exists() else ""
    config = tomlkit.parse(original)
    for key, value in ${builtins.toJSON approvals}.items():
        if config.get(key) != value:
            config[key] = value
    updated = tomlkit.dumps(config)
    if updated != original:
        tmp = NamedTemporaryFile(dir=path.parent, mode="w", delete=False)
        try:
            with tmp:
                tmp.write(updated)
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
  '';
in
{
  home.activation.codexApprovals = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    run ${python}/bin/python ${setApprovals}
  '';

  home.shellAliases.codexu = "codex --config model_reasoning_effort=ultra";

  dot.home.file.".codex/AGENTS.md".source = "codex/AGENTS.md";

  dot.programs.codex = {
    enable = true;

    settings = approvals // {
      tui.status_line = [
        "model-with-reasoning"
        "context-remaining"
        "weekly-limit"
      ];
      # Increase concurrent threads from the default of 4 to 16.
      agents.max_concurrent_threads_per_session = 16;
    };

    hooks.Stop = [
      {
        hooks = [
          {
            type = "command";
            command = "tmux-notice on codex-wait >/dev/null 2>&1 || true";
            timeout = 5;
          }
        ];
      }
    ];
  };
}
