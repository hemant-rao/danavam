#!/usr/bin/env python
"""
Wrapper script that applies the Danavam proxy patch before running OpenJarvis CLI.
"""
import sys
import os

# Add the lib directory to sys.path so we can import the patch
lib_dir = os.path.dirname(os.path.abspath(__file__))
if lib_dir not in sys.path:
    sys.path.insert(0, lib_dir)

# Import and apply the patch
import openjarvis_patch

# Now run the OpenJarvis CLI
from openjarvis.cli import main

if __name__ == '__main__':
    main()