#!/bin/sh
# Builds the plug-in and lays it out as the VST3 folder a DAW looks for, in plugin/out.
# Usage: plugin/bundle.sh [debug]   (Windows: run it in Git Bash)
set -e
cd "$(dirname "$0")"
if [ "$1" = debug ]; then flag=; kind=debug; else flag=--release; kind=release; fi
out=out/Midigen.vst3/Contents
rm -rf out/Midigen.vst3
case "$(uname -s)" in
  Darwin)
    for t in aarch64-apple-darwin x86_64-apple-darwin; do cargo build $flag --target $t; done
    mkdir -p "$out/MacOS"
    lipo -create -output "$out/MacOS/Midigen" target/aarch64-apple-darwin/$kind/libmidigen_plugin.dylib target/x86_64-apple-darwin/$kind/libmidigen_plugin.dylib
    printf 'BNDL????' > "$out/PkgInfo"
    sed "s/VERSION/$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)/" Info.plist > "$out/Info.plist"
    codesign --force --sign - out/Midigen.vst3
    ;;
  Linux)
    cargo build $flag
    mkdir -p "$out/x86_64-linux"
    cp target/$kind/libmidigen_plugin.so "$out/x86_64-linux/Midigen.so"
    ;;
  *)
    cargo build $flag
    mkdir -p "$out/x86_64-win"
    cp target/$kind/midigen_plugin.dll "$out/x86_64-win/Midigen.vst3"
    ;;
esac
echo "Made plugin/out/Midigen.vst3"
