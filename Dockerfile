# Use an official Node runtime as a parent image
FROM node:24

# Set the working directory in the container
WORKDIR /usr/src/app

# Production mode: Secure session cookies, no stack traces on error pages, the production
# secrets checks, and npm install skips devDependencies
ENV NODE_ENV=production

# Copy package.json and package-lock.json
COPY package*.json ./

# Install dependencies
RUN npm install

# Bundle app source inside Docker image
COPY . .

# Your app binds to port 3000 so you'll use the EXPOSE instruction to have it mapped by the docker daemon
EXPOSE 3000

# Define the command to run your app
CMD [ "./bin/www" ]