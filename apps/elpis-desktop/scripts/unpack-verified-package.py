"""Install ordinary package files from an authenticated Actions artifact, preserving executable bits."""
import pathlib
import shutil
import sys
import tarfile
import zipfile

archive, destination = map(pathlib.Path, sys.argv[1:])
# Exclusive directory creation: never overwrite an installed version.
destination.mkdir()
with zipfile.ZipFile(archive) as outer, outer.open("package.tar") as stream, tarfile.open(fileobj=stream, mode="r|") as package:
    for member in package:
        name = pathlib.PurePosixPath(member.name)
        if not name.parts or name.parts[0] not in {"app", "runtime", "launch", "manifest.json"} or ".." in name.parts:
            raise ValueError("Unexpected package entry")
        output = destination / name
        if member.isdir():
            output.mkdir()
        elif member.isfile():
            with package.extractfile(member) as source, output.open("xb") as target:
                shutil.copyfileobj(source, target, 1024 * 1024)
            output.chmod(member.mode & 0o777)
        else:
            raise ValueError("Expected a regular package file or directory")
