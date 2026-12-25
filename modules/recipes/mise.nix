{ lib, pkgs, ... }:

let
  version = "2026.12.17";
  releases = {
    aarch64-darwin = {
      target = "macos-arm64";
      hash = "sha256-Dd5gcd7PIc6eTQLSX7M8ghPqXPpdPorRCH0RKKH4tas=";
    };
    x86_64-linux = {
      target = "linux-x64-musl";
      hash = "sha256-Yqbq09TOnwd0NYQ/9IzqMnwv2X6Mn7MLxqhPWY9n09k=";
    };
  };
  release = releases.${pkgs.stdenv.hostPlatform.system} or null;
in
{
  dot.programs.mise = {
    enable = true;

    # Use upstream binaries until nixpkgs catches up, without rebuilding mise from source.
    package = lib.mkIf (release != null && lib.versionOlder pkgs.mise.version version) (
      pkgs.stdenvNoCC.mkDerivation {
        pname = "mise";
        inherit version;
        src = pkgs.fetchurl {
          url = "https://github.com/jdx/mise/releases/download/v${version}/mise-v${version}-${release.target}.tar.xz";
          inherit (release) hash;
        };

        nativeBuildInputs = [ pkgs.installShellFiles ];
        dontBuild = true;
        dontStrip = true; # Preserve the upstream macOS signature.
        installPhase = ''
          runHook preInstall
          install -Dm755 bin/mise "$out/bin/mise"
          installManPage man/man1/mise.1
          mkdir -p "$out/lib/mise"
          touch "$out/lib/mise/.disable-self-update"
          export HOME="$TMPDIR"
          for shell in bash fish zsh; do
            "$out/bin/mise" completion "$shell" > "mise.$shell"
          done
          installShellCompletion --cmd mise --bash mise.bash --fish mise.fish --zsh mise.zsh
          runHook postInstall
        '';
        meta.mainProgram = "mise";
      }
    );

    zshIntegration.enable = true;
    nushellIntegration.enable = true;

    idiomaticVersionFiles = {
      python.enable = true;
      node.enable = true;
      ruby.enable = true;
      terraform.enable = true;
    };
  };
}
