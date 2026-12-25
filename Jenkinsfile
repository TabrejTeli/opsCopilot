pipeline {
  agent any

  environment {
    DOCKER_HUB = credentials('docker-hub-creds')
  }

  stages {
    stage('Login & Install Scout') {
      steps {
        sh '''
          echo "$DOCKER_HUB_PSW" | docker login -u "$DOCKER_HUB_USR" --password-stdin
          curl -sSfL https://raw.githubusercontent.com/docker/scout-cli/main/install.sh | sh -s -- -b /usr/local/bin
        '''
      }
    }

    stage('Build Images') {
      steps {
        sh 'docker compose build'
      }
    }

    stage('Scan CVEs') {
      steps {
        sh '''
          docker-scout cves opscopilot/incident-api:local --only-severity critical,high --exit-code
          docker-scout cves opscopilot/auth-gateway:local --only-severity critical,high --exit-code
        '''
      }
    }

    stage('Smoke Test Stack') {
      steps {
        sh '''
          cat << 'EOF' > .env
JWT_ACCESS_SECRET=ci-test-access-secret-do-not-use-in-prod
JWT_REFRESH_SECRET=ci-test-refresh-secret-do-not-use-in-prod
EOF
          docker compose up -d --no-build --wait
          curl -sf http://localhost:8080/gateway-health
          curl -sf http://localhost:8080/api/v1/incidents
        '''
      }
    }
  }

  post {
    failure {
      sh 'docker compose logs --tail 50 || true'
    }
    always {
      sh '''
        docker compose down -v || true
        rm -f .env
        docker logout || true
      '''
    }
  }
}
