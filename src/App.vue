<script setup lang="ts">
  import { RouterLink, RouterView } from 'vue-router'
</script>

<script lang="ts">
  export default {
    name: 'App',
    components: {
      RouterLink,
      RouterView
    },
    mounted() {
      this.$vuetify.theme.dark = true
    }
  }

</script>

<template>

  <v-app theme="dark">
    <v-main>
      <v-container>
	<v-row>
	  <v-col>
	    <header>
	      <router-link to="/" class="logo"><img alt="bikefix logo" class="logo" src="/bikefix.png" width="300" height="125" /></router-link>
	    </header>
	    <router-view />
	  </v-col>
	</v-row>
      </v-container>
    </v-main>
  </v-app>

</template>

<style>

body { 
  margin: 0;
  font-family: Arial, Helvetica, sans-serif;
  background-color: rgb(18, 18, 18);
}

</style>
<style scoped>
* {box-sizing: border-box;}

body { 
  margin: 0;
  font-family: Arial, Helvetica, sans-serif;
  background-color: #000;
}

header {
  overflow: hidden;
  padding: 20px 10px;
}

header a {
  color: black;
  text-align: center;
  padding: 12px;
  text-decoration: none;
  font-size: 18px; 
  line-height: 25px;
  border-radius: 4px;
}

header a.logo {
  font-size: 25px;
  font-weight: bold;
}

</style>
