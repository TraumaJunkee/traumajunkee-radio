# frozen_string_literal: true

# Installs the local traumajunkee-radio command and its tjradio alias.
class TraumajunkeeRadio < Formula
  desc "Personal YouTube audio station manager for macOS"
  homepage "file:///Users/adamwalton/Developer/traumajunkee-radio"
  url "file:///Users/adamwalton/Developer/traumajunkee-radio",
      using:    :git,
      tag:      "v0.2.0",
      revision: "937cc7b437ee83ef31bb526f0ed5ee82e324e179"
  license "MIT"

  depends_on "fzf"
  depends_on "mpv"
  depends_on "node"
  depends_on "python@3.14"
  depends_on "yt-dlp"

  def install
    libexec.install "src/traumajunkee_radio", "src/traumajunkee-radio.py"
    python = formula_opt_bin("python@3.14")/"python3.14"
    %w[traumajunkee-radio tjradio].each do |command|
      (bin/command).write <<~SH
        #!/bin/sh
        exec "#{python}" "#{libexec}/traumajunkee-radio.py" "$@"
      SH
    end
  end

  test do
    ENV["TRAUMAJUNKEE_RADIO_DATA_DIR"] = testpath/"data"
    ENV["TRAUMAJUNKEE_RADIO_CACHE_DIR"] = testpath/"cache"

    assert_match "traumajunkee-radio 0.2.0", shell_output("#{bin}/traumajunkee-radio --version")
    assert_match "traumajunkee-radio 0.2.0", shell_output("#{bin}/tjradio --version")
    assert_match "--agent-help", shell_output("#{bin}/traumajunkee-radio --help")
    assert_equal "", shell_output("#{bin}/traumajunkee-radio --no-interactive list")
    assert_match '"state": "stopped"', shell_output("#{bin}/traumajunkee-radio status --json")
  end
end
