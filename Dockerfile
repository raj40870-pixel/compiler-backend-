
FROM ubuntu:22.04

# Avoid prompts during apt installs
ENV DEBIAN_FRONTEND=noninteractive

# Install Node.js, npm, compilers and Ruby build dependencies
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        curl \
        wget \
        gnupg \
        ca-certificates \
        build-essential \
        gcc \
        g++ \
        python3 \
        openjdk-17-jdk \
        golang-go \
        php-cli \
        rustc \
        cargo \
        lua5.4 \
        perl \
        r-base \
        scala \
        clang \
        libicu-dev \
        libcurl4 \
        libxml2 \
        libz3-dev \
        libpython3.10 \
        unzip \
        libssl-dev \
        libyaml-dev \
        libreadline-dev \
        zlib1g-dev \
        libffi-dev \
        libgdbm-dev \
        libncurses-dev; \
    ln -sf /usr/bin/lua5.4 /usr/local/bin/lua; \
    curl -fsSL https://deb.nodesource.com/setup_20.x -o /tmp/nodesource_setup.sh; \
    bash /tmp/nodesource_setup.sh; \
    apt-get install -y --no-install-recommends nodejs; \
    npm install -g typescript ts-node; \
    wget https://packages.microsoft.com/config/ubuntu/22.04/packages-microsoft-prod.deb -O /tmp/packages-microsoft-prod.deb; \
    dpkg -i /tmp/packages-microsoft-prod.deb; \
    rm /tmp/packages-microsoft-prod.deb; \
    apt-get update; \
    apt-get install -y --no-install-recommends dotnet-sdk-8.0; \
    curl -fL https://github.com/JetBrains/kotlin/releases/download/v2.1.0/kotlin-compiler-2.1.0.zip -o /tmp/kotlin.zip; \
    unzip /tmp/kotlin.zip -d /opt; \
    rm /tmp/kotlin.zip; \
    ln -sf /opt/kotlinc/bin/kotlinc /usr/local/bin/kotlinc; \
    ln -sf /opt/kotlinc/bin/kotlin /usr/local/bin/kotlin; \
    curl -fsSL https://storage.googleapis.com/dart-archive/channels/stable/release/latest/sdk/dartsdk-linux-x64-release.zip -o /tmp/dart.zip; \
    unzip /tmp/dart.zip -d /opt; \
    rm /tmp/dart.zip; \
    ln -sf /opt/dart-sdk/bin/dart /usr/local/bin/dart; \
    curl -fsSL https://julialang-s3.julialang.org/bin/linux/x64/1.10/julia-1.10.5-linux-x86_64.tar.gz -o /tmp/julia.tar.gz; \
    tar -xzf /tmp/julia.tar.gz -C /opt; \
    rm /tmp/julia.tar.gz; \
    ln -sf /opt/julia-1.10.5/bin/julia /usr/local/bin/julia; \
    curl -fsSL https://download.swift.org/swift-5.10.1-release/ubuntu2204/swift-5.10.1-RELEASE/swift-5.10.1-RELEASE-ubuntu22.04.tar.gz -o /tmp/swift.tar.gz; \
    tar -xzf /tmp/swift.tar.gz -C /opt; \
    rm /tmp/swift.tar.gz; \
    ln -sf /opt/swift-5.10.1-RELEASE-ubuntu22.04/usr/bin/swift /usr/local/bin/swift; \
    ln -sf /opt/swift-5.10.1-RELEASE-ubuntu22.04/usr/bin/swiftc /usr/local/bin/swiftc; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# Install additional TermCode languages (apt)
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        xz-utils \
        groovy \
        racket \
        elixir \
        erlang \
        tcl \
        gawk \
        gfortran \
        nasm \
        swi-prolog \
        pkg-config \
        libpcre2-dev \
        libevent-dev \
        libgc-dev \
        ldc \
        valac \
        gnucobol \
        guile-3.0 \
        sbcl \
        gforth \
        powershell \
        zsh \
        fish \
        octave; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# Install Zig, Crystal, Deno, Bun
RUN set -eux; \
    curl -fsSL https://ziglang.org/download/0.13.0/zig-linux-x86_64-0.13.0.tar.xz -o /tmp/zig.tar.xz; \
    tar -xJf /tmp/zig.tar.xz -C /opt; \
    rm /tmp/zig.tar.xz; \
    ln -sf /opt/zig-linux-x86_64-0.13.0/zig /usr/local/bin/zig; \
    curl -fL https://github.com/crystal-lang/crystal/releases/download/1.13.3/crystal-1.13.3-1-linux-x86_64.tar.gz -o /tmp/crystal.tar.gz; \
    tar -xzf /tmp/crystal.tar.gz -C /opt; \
    rm /tmp/crystal.tar.gz; \
    ln -sf /opt/crystal-1.13.3-1/bin/crystal /usr/local/bin/crystal; \
    curl -fL https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip -o /tmp/deno.zip; \
    unzip /tmp/deno.zip -d /usr/local/bin; \
    rm /tmp/deno.zip; \
    chmod +x /usr/local/bin/deno; \
    curl -fL https://github.com/oven-sh/bun/releases/latest/download/bun-linux-x64.zip -o /tmp/bun.zip; \
    unzip /tmp/bun.zip -d /opt/bun; \
    rm /tmp/bun.zip; \
    ln -sf /opt/bun/bun-linux-x64/bun /usr/local/bin/bun; \
    curl -fsSL https://nim-lang.org/download/nim-2.0.8-linux_x64.tar.xz -o /tmp/nim.tar.xz; \
    tar -xJf /tmp/nim.tar.xz -C /opt; \
    rm /tmp/nim.tar.xz; \
    ln -sf /opt/nim-2.0.8/bin/nim /usr/local/bin/nim; \
    curl -fL https://github.com/gleam-lang/gleam/releases/download/v1.14.0/gleam-v1.14.0-x86_64-unknown-linux-musl.tar.gz -o /tmp/gleam.tar.gz; \
    tar -xzf /tmp/gleam.tar.gz -C /usr/local/bin; \
    rm /tmp/gleam.tar.gz; \
    chmod +x /usr/local/bin/gleam

# Install official patched Ruby 3.3.14 from source
RUN set -eux; \
    cd /tmp; \
    curl -fsSLO https://cache.ruby-lang.org/pub/ruby/3.3/ruby-3.3.14.tar.xz; \
    echo "e24ef6d97095a9c42bf8259a2de33a25aac8d92bb48fefdbdc81724b87784854  ruby-3.3.14.tar.xz" | sha256sum -c -; \
    tar -xJf ruby-3.3.14.tar.xz; \
    cd ruby-3.3.14; \
    ./configure --prefix=/usr/local --disable-install-doc; \
    make -j2; \
    make install; \
    test "$(ruby -e 'print RUBY_VERSION')" = "3.3.14"; \
    ruby --version; \
    gem --version; \
    cd /; \
    rm -rf /tmp/ruby-3.3.14 /tmp/ruby-3.3.14.tar.xz

# Environment configuration
ENV PATH="/usr/local/bin:/opt/swift-5.10.1-RELEASE-ubuntu22.04/usr/bin:${PATH}" \
    JAVA_HOME="/usr/lib/jvm/java-17-openjdk-amd64" \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    DOTNET_GENERATE_ASPNET_CERTIFICATE=0 \
    JAVA_OPTS="-Xmx384m -Xms64m -XX:+TieredCompilation -XX:TieredStopAtLevel=1"

# Pre-warm .NET SDK, NuGet caches, and Kotlin compiler
RUN set -eux; \
    dotnet new console -o /tmp/warmup-cs; \
    cd /tmp/warmup-cs; \
    dotnet build -c Release; \
    cd /; \
    rm -rf /tmp/warmup-cs; \
    echo 'fun main() { println("warm") }' > /tmp/warm.kt; \
    kotlinc /tmp/warm.kt -J-Xmx384m -J-XX:+TieredCompilation -J-XX:TieredStopAtLevel=1 -d /tmp/warm.jar; \
    echo 'void main() => print("warm");' > /tmp/warm.dart; \
    dart run /tmp/warm.dart; \
    Rscript -e 'cat("warm\n")'; \
    perl -e 'print "warm\n"'; \
    (echo 'object Main extends App { println("warm") }' > /tmp/warm.scala && scala /tmp/warm.scala || true); \
    (echo 'println("warm")' > /tmp/warm.jl && julia /tmp/warm.jl || true); \
    (echo 'print("warm")' > /tmp/warm.swift && swift /tmp/warm.swift || true); \
    (echo 'const std = @import("std"); pub fn main() !void { std.debug.print("warm\n", .{}); }' > /tmp/warm.zig && zig run /tmp/warm.zig || true); \
    (echo 'puts "warm"' > /tmp/warm.cr && crystal run /tmp/warm.cr || true); \
    rm -rf /tmp/warm*; \
    chmod 1777 /tmp

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy source code
COPY . .

# Build TypeScript code
RUN npm run build \
    && mkdir -p /app/bin/runs \
    && chmod -R 777 /app/bin

# Expose port
EXPOSE 8080

# Start the server
CMD ["npm", "start"]
