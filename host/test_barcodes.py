"""Tests for the barcode lookup. Run: python3 -m unittest host/test_barcodes.py"""

import gzip
import json
import os
import random
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import barcodes as b  # noqa: E402

random.seed(1)
SEQ = "".join(random.choice("ACGT") for _ in range(300))
OTHER = "".join(random.choice("ACGT") for _ in range(300))


def m(name, identity, specimen=None, coverage=100.0, mm="MM1"):
    return {"name": name, "identity": identity, "specimen": specimen or f"inat:{random.random()}", "coverage": coverage, "mm": mm}


class Names(unittest.TestCase):
    def test_tidy(self):
        for given, want in {
            "Amanita ocreata Peck": "Amanita ocreata",
            "Amanita gemmata (Fr.) Bertill.": "Amanita gemmata",
            "Amanita muscaria var. alba": "Amanita muscaria var. alba",
            'Amanita "sp-IN57"': "Amanita sp. 'IN57'",
            "Russula sp. 'compacta-IN01'": "Russula sp. 'compacta-IN01'",
            "Russula": "Russula",
        }.items():
            self.assertEqual(b.tidy_name(given), want)

    def test_kind(self):
        self.assertEqual([b.name_kind(n) for n in ("Amanita ocreata", "Russula sp. 'IN2'", "Russula", "Cortinarius fulvescens group")],
                         ["species", "provisional", "genus", "group"])

    def test_names_above_genus_dont_vote(self):
        self.assertEqual([b.can_vote(n) for n in ("Fungi", "Cortinariaceae", "Agaricales", "unnamed", "Russula")],
                         [False, False, False, False, True])


class AdjustedIdentity(unittest.TestCase):
    """Values from MycoMap's scoreAlignment for the same pairs."""

    def test_longer_runs_cost_nothing(self):
        self.assertEqual(b.adjusted_identity("ACGTAAAAACGT", "ACGTAAA--CGT"), 100)

    def test_a_gap_costs_one(self):
        self.assertAlmostEqual(b.adjusted_identity("ACGTGCATTCGA", "ACGT---TTCGA"), 90.0)

    def test_substitution_ambiguity_and_overhang(self):
        self.assertAlmostEqual(b.adjusted_identity("ACGTACGTAC", "ACGTTCGTAC"), 90.0)
        self.assertEqual(b.adjusted_identity("ACGTRCGTAC", "ACGTACGTAC"), 100)
        self.assertEqual(b.adjusted_identity("GGACGTACGT--", "--ACGTACGTCC"), 100)


class Decide(unittest.TestCase):
    def test_perfect_matches_that_agree_win_over_looser_ones(self):
        r = b.decide([m("Russula a", 100), m("Russula a", 100)] + [m("Russula b", 99.6)] * 9)
        self.assertEqual((r["status"], r["name"], r["floor"], r["votes"], r["total"]), ("named", "Russula a", 100, 2, 2))

    def test_a_specimen_votes_once_per_name(self):
        r = b.decide([m("Russula a", 100, "inat:1")] * 5 + [m("Russula b", 99.6), m("Russula b", 99.7), m("Russula b", 99.8)])
        self.assertEqual((r["name"], r["votes"], r["total"], r["floor"]), ("Russula b", 3, 4, 99.5))

    def test_every_name_has_the_best_sequence_of_its_specimens(self):
        r = b.decide([m("Russula a", 99.8)] * 9 + [m("Russula a", 99.9), m("Russula b", 99.6, "inat:7", mm="MM8"), m("Russula b", 99.9, "inat:7", mm="MM9")]
                     + [m("Russula a", 99.7) for _ in range(5)])
        self.assertEqual(len(r["examples"]), b.MAX_EXAMPLES)
        self.assertEqual(r["others"][0]["examples"], [{"specimen": "inat:7", "mm": "MM9"}])

    def test_one_match_is_enough_only_at_99(self):
        r = b.decide([m("Russula sp. 'IN1'", 100)])
        self.assertEqual((r["status"], r["kind"], r["floor"]), ("named", "provisional", 99.0))

    def test_split_names_are_mixed(self):
        r = b.decide([m("Amanita muscaria", 99.8)] * 1 + [m("Amanita muscaria", 99.8), m("Amanita persicina", 99.8), m("Amanita persicina", 99.8)])
        self.assertEqual((r["status"], [n["votes"] for n in r["others"]]), ("mixed", [2, 2]))

    def test_nothing_close_short_overlaps_and_no_matches(self):
        r = b.decide([m("Russula a", 97.2), m("Russula b", 98.1), m("Russula c", 100, coverage=40)])
        self.assertEqual((r["status"], [n["name"] for n in r["others"]]), ("none", ["Russula b", "Russula a"]))
        self.assertEqual(b.decide([]), {"status": "none", "others": []})


class Lookup(unittest.TestCase):
    """A real build and lookup, with stand-ins for the two BLAST+ programs."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        patch = mock.patch.object(b, "DATA_DIR", self.dir / "data dir")
        patch.start()
        self.addCleanup(patch.stop)
        disk = mock.patch("shutil.disk_usage", return_value=mock.Mock(free=b.MIN_FREE_BYTES))
        self.disk = disk.start()  # these small builds don't need the real space
        self.addCleanup(disk.stop)
        bin_dir = b.DATA_DIR / "blast" / b.BLAST_VERSION
        bin_dir.mkdir(parents=True)
        # makeblastdb keeps the FASTA; blastn answers every sequence as an end-to-end match.
        (bin_dir / "makeblastdb").write_text(f"#!{sys.executable}\nimport shutil; shutil.copy('barcodes.fasta', 'barcodes.nsq')\n")
        (bin_dir / "blastn").write_text(f"""#!{sys.executable}
import sys
q = sys.stdin.read().split()[1]
name = None
for line in open(sys.argv[sys.argv.index("-db") + 1] + ".nsq"):
    if line[0] == ">": name = line[1:].strip()
    else:
        s = line.strip()
        if len(s) == len(q): print(name, 1, len(q), q, s, sep="\\t")
""")
        for f in bin_dir.iterdir():
            os.chmod(f, 0o755)
        self.rows = [
            ("MM1", "Russula alba Peck", "inat:1", "yes", "verified", SEQ),
            ("MM2", "Russula alba", "inat:2", "yes", "verified", SEQ),
            ("MM3", "Russula alba", "mo:3", "yes", "verified", SEQ),
            ("MM4", "Gymnopus b", "inat:4", "yes", "rejected", SEQ),
            ("MM5", "Gymnopus b", "inat:5", "no", "verified", SEQ),
            ("MM6", "Amanita c", "inat:6", "yes", "verified", OTHER),
        ]

    def fake_download(self, url, target):
        head = "mm_id\tname\tobservation\tin_reference_set\tvalidation\n"
        text = head + "".join("\t".join(r[:5]) + "\n" for r in self.rows) if url.endswith(b.NAMES) else \
            "".join(f">{r[0]}\n{r[5]}\n" for r in self.rows)
        with gzip.open(target, "wt") as f:
            f.write(text)
        return "https://downloads.example/prod/2026-12-23/file.gz"

    def test_not_set_up(self):
        r = b.answer({"type": "barcode", "sequence": SEQ})
        self.assertEqual((r["type"], r["setup"]), ("error", True))

    def test_update_then_lookup(self):
        with mock.patch.object(b, "download", self.fake_download):
            self.assertEqual(b.answer({"type": "barcode_update"})["data"], {"version": "2026-12-23", "sequences": 4, "distinct": 2})
        r = b.answer({"type": "barcode", "sequence": ">x\n" + SEQ.lower(), "observation": "inat:1"})["data"]
        self.assertEqual((r["status"], r["name"], r["votes"], r["total"], r["own"]), ("named", "Russula alba", 2, 2, ["Russula alba"]))
        self.assertEqual(r["examples"], [{"specimen": "inat:2", "mm": "MM2"}, {"specimen": "mo:3", "mm": "MM3"}])
        # Without the observation, its own sequence counts like any other.
        self.assertEqual(b.lookup(SEQ)["votes"], 3)

    def test_a_shrunken_or_broken_update_keeps_the_old_database(self):
        with mock.patch.object(b, "download", self.fake_download):
            b.update()
            self.rows = self.rows[:1]
            self.assertIn("less than half", b.answer({"type": "barcode_update"})["message"])
        with mock.patch.object(b, "download", side_effect=OSError("offline")):
            self.assertEqual(b.answer({"type": "barcode_update"})["message"], "offline")
        self.assertEqual(b.lookup(SEQ)["votes"], 3)
        self.assertEqual(len(list(b.DATA_DIR.glob("build-*"))), 1)
        self.assertEqual(list(b.DATA_DIR.glob("tmp-*")), [])

    def test_too_little_disk_space(self):
        self.disk.return_value.free = b.MIN_FREE_BYTES - 1
        with mock.patch.object(b, "download") as download:
            self.assertIn("disk space", b.answer({"type": "barcode_update"})["message"])
        download.assert_not_called()

    def test_files_from_two_releases_are_refused(self):
        def mixed(url, target):
            came_from = self.fake_download(url, target)
            return came_from.replace("-23", "-24") if url.endswith(b.NAMES) else came_from

        with mock.patch.object(b, "download", mixed):
            self.assertIn("Try again", b.answer({"type": "barcode_update"})["message"])
        self.assertEqual(list(b.DATA_DIR.glob("build-*")), [])

    def test_an_update_waits_for_a_lookup_before_deleting_its_build(self):
        with mock.patch.object(b, "download", self.fake_download):
            b.update()
            real, seen, updating = b.current_build, [], []

            def update_meanwhile():
                got = real()
                if threading.current_thread() is threading.main_thread():
                    t = threading.Thread(target=b.update)
                    t.start()
                    updating.append(t)
                    deadline = time.monotonic() + 20
                    while real()[0] == got[0] and time.monotonic() < deadline:
                        time.sleep(0.01)
                    time.sleep(0.2)  # time enough to delete it, were it not held
                    seen.append(real()[0] != got[0])
                return got

            with mock.patch.object(b, "current_build", update_meanwhile):
                self.assertEqual(b.lookup(SEQ)["votes"], 3)
                updating[0].join(20)
        self.assertEqual(seen, [True])
        self.assertEqual(len(list(b.DATA_DIR.glob("build-*"))), 1)

    def test_bad_sequences(self):
        for bad in ("Use this no.", "ACGT", None, "ACGT" * 2000):
            self.assertEqual(b.answer({"type": "barcode", "sequence": bad})["type"], "error")

    def test_blast_with_a_wrong_checksum_is_not_installed(self):
        for f in (b.DATA_DIR / "blast" / b.BLAST_VERSION).iterdir():
            f.unlink()
        import io
        import tarfile
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w:gz") as tar:
            for name in b.PROGRAMS:
                info = tarfile.TarInfo(f"ncbi-blast/bin/{name}")
                info.size = 1
                tar.addfile(info, io.BytesIO(b"x"))
        raw.seek(0)
        with mock.patch.object(b, "_open", return_value=raw), mock.patch.object(b, "find_program", return_value=None), \
                mock.patch("platform.system", return_value="Linux"), mock.patch("platform.machine", return_value="x86_64"):
            with self.assertRaisesRegex(RuntimeError, "checksum"):
                b.install_blast()
        self.assertEqual(list((b.DATA_DIR / "blast" / b.BLAST_VERSION).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
