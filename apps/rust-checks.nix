{ pkgs }:

let
  inherit (pkgs) lib;

  crates = map baseNameOf (fromTOML (builtins.readFile ../Cargo.toml)).workspace.members;

  checkInputs = {
    herdr-switcher = [ pkgs.bash ];
    tm-switcher = [ pkgs.bash ];
    worktree = [ pkgs.git ];
  };

  mkCheck =
    kind: crate: attrs:
    pkgs.rustPlatform.buildRustPackage (
      {
        pname = "rust-${kind}-${crate}";
        version = "0.1.0";
        src = import ./rust-src.nix { inherit lib; };
        cargoLock.lockFile = ../Cargo.lock;
        buildInputs = [ pkgs.sqlite ];
        installPhase = ''
          touch "$out"
        '';
      }
      // attrs
    );

  clippy =
    name: selectedCrates:
    mkCheck "clippy" name {
      nativeBuildInputs = [ pkgs.clippy ];
      buildPhase = ''
        runHook preBuild
        ${lib.concatMapStringsSep "\n" (
          crate: "cargo clippy --offline -p ${lib.escapeShellArg crate} --all-targets -- -D warnings"
        ) selectedCrates}
        runHook postBuild
      '';
      doCheck = false;
    };

  test =
    crate:
    mkCheck "test" crate {
      dontCargoBuild = true;
      cargoTestFlags = [
        "-p"
        crate
      ];
      nativeCheckInputs = checkInputs.${crate} or [ ];
    };
in
{
  # Keep the same per-crate Cargo invocations without recompiling shared
  # dependencies in separate Nix sandboxes.
  workspace = {
    rust-clippy = clippy "workspace" crates;
    rust-test = mkCheck "test" "workspace" {
      dontCargoBuild = true;
      nativeCheckInputs = lib.unique (lib.concatLists (lib.attrValues checkInputs));
      checkPhase = ''
        for crate in ${lib.escapeShellArgs crates}; do
          (
            cargoTestFlags=(-p "$crate")
            cargoCheckHook
          )
        done
      '';
    };
  };

  perCrate = lib.listToAttrs (
    lib.concatMap (crate: [
      (lib.nameValuePair "rust-clippy-${crate}" (clippy crate [ crate ]))
      (lib.nameValuePair "rust-test-${crate}" (test crate))
    ]) crates
  );
}
