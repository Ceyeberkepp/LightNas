from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
import unittest


SCRIPT = (Path(__file__).resolve().parents[1] / "iso" / "build.sh").read_text()
NORMALIZE = SCRIPT.split("# BEGIN LIGHTNAS BUILD-ONLY KERNEL SELECTION\n", 1)[1].split(
    "# END LIGHTNAS BUILD-ONLY KERNEL SELECTION", 1)[0]
CURRENT = "6.12.122+deb13-amd64"
OLD = "6.12.121+deb13-amd64"


class LiveKernelRollover(unittest.TestCase):
    def scenario(self, versions, mode="normal"):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            boot = root / "boot"
            modules = root / "modules"
            boot.mkdir()
            modules.mkdir()
            for release in versions:
                (boot / f"vmlinuz-{release}").write_text("test-only")
                (modules / release).mkdir()
            fixture = r'''
boot="$1"
modules="$2"
current="$3"
mode="$4"
dpkg-query() {
  if [[ "$1" == -W && "$2" == '-f=${Depends}' && "$3" == linux-image-amd64 ]]; then
    if [[ "$mode" == ambiguous ]]; then
      printf 'linux-image-%s | linux-image-6.1.0-old-amd64\n' "$current"
    else
      printf 'linux-image-%s (= 6.12.122-1)\n' "$current"
    fi
  elif [[ "$1" == -W && "$2" == '-f=${db:Status-Status}' && "$3" == linux-headers-* ]]; then
    [[ "$mode" == noheaders ]] && return 1
    printf 'installed'
  elif [[ "$1" == -S && "$mode" != unowned ]]; then
    printf 'linux-image-%s: %s\n' "${2##*/vmlinuz-}" "$2"
  else
    return 1
  fi
}
dpkg() {
  [[ "$1" == '--purge' ]] || return 8
  shift
  if [[ "$mode" == dependency ]]; then return 10; fi
  for package; do
    echo "fixture purged $package" >&2
    [[ "$package" == linux-image-* && "$mode" != stuck ]] || continue
    rm -- "$boot/vmlinuz-${package#linux-image-}" || return 9
  done
}
normalize_live_boot_kernel "$boot" "$modules"
'''
            result = run(["bash", "-c", NORMALIZE + fixture, "--", str(boot), str(modules), CURRENT, mode],
                         capture_output=True, text=True, timeout=5)
            return result, sorted(p.name for p in boot.iterdir())

    def test_single_kernel_needs_no_cleanup(self):
        run_result, _ = self.scenario([CURRENT])
        self.assertEqual(run_result.returncode, 0)
        self.assertEqual(run_result.stdout.strip(), CURRENT)
        self.assertNotIn("fixture purged", run_result.stderr)

    def test_rollover_drops_only_old_package_and_keeps_selected_kernel(self):
        run_result, images = self.scenario([OLD, CURRENT])
        self.assertEqual(run_result.returncode, 0)
        self.assertEqual(run_result.stdout.strip(), CURRENT)
        self.assertEqual(images, [f"vmlinuz-{CURRENT}"])
        self.assertEqual(run_result.stderr.count("fixture purged"), 2)
        self.assertLess(run_result.stderr.index(f"fixture purged linux-headers-{OLD}"),
                        run_result.stderr.index(f"fixture purged linux-image-{OLD}"))
        self.assertIn(f"fixture purged linux-image-{OLD}", run_result.stderr)

    def test_missing_current_or_unowned_obsolete_image_stops_before_cleanup(self):
        for versions, mode in [([OLD], "normal"), ([OLD,CURRENT], "unowned"), ([OLD,CURRENT], "ambiguous")]:
            run_result, images = self.scenario(versions, mode)
            self.assertNotEqual(run_result.returncode, 0)
            self.assertNotIn("fixture purged", run_result.stderr)
            self.assertEqual(len(images),len(versions))

    def test_dependency_conflict_aborts_and_no_headers_is_supported(self):
        refused, untouched = self.scenario([OLD,CURRENT], "dependency")
        self.assertNotEqual(refused.returncode, 0)
        self.assertEqual(len(untouched),2)
        absent, cleaned = self.scenario([OLD,CURRENT], "noheaders")
        self.assertEqual(absent.returncode, 0)
        self.assertEqual(cleaned, [f"vmlinuz-{CURRENT}"])
        self.assertNotIn("fixture purged linux-headers-",absent.stderr)

    def test_nonremoval_aborts_instead_of_building_ambiguous_image(self):
        run_result, images = self.scenario([OLD,CURRENT], "stuck")
        self.assertNotEqual(run_result.returncode, 0)
        self.assertEqual(len(images),2)


if __name__ == "__main__":
    unittest.main()
