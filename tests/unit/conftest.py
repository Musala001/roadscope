import os
import tempfile

# Every test run gets a throwaway data folder; nothing touches the real data/.
_tmp = tempfile.mkdtemp(prefix="roadscope-test-")
os.environ["ROADSCOPE_DATA_DIR"] = _tmp
os.environ["MAX_SURVEYS_PER_WORKSPACE"] = "3"
os.environ["ROADSCOPE_MODE"] = "local"
