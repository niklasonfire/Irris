FROM node:24-bookworm-slim AS node
FROM rust:1-slim-bookworm AS rust

FROM ghcr.io/actions/actions-runner:2.339.1
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential clang cmake file libssl-dev openjdk-17-jdk-headless \
      perl pkg-config python3 unzip zip \
    && rm -rf /var/lib/apt/lists/* \
    && gpasswd -d runner sudo && gpasswd -d runner docker

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=rust /usr/local/cargo/bin/rustup /usr/local/bin/rustup-init

ENV JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    ANDROID_HOME=/opt/android-sdk \
    NDK_HOME=/opt/android-sdk/ndk/28.2.13676358 \
    RUSTUP_TOOLCHAIN=1.100 \
    PATH=/home/runner/.cargo/bin:/opt/android-sdk/platform-tools:${PATH}
USER runner
WORKDIR /home/runner
RUN rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.100 --target aarch64-linux-android \
    && mkdir -p .npm .cargo/registry .cargo/git .gradle \
    && node --version && npm --version && java -version \
    && cargo --version && rustc --version \
    && rustup target list --installed | grep -Fx aarch64-linux-android
